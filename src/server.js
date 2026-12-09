// rea-remake-api — zero-dependency dev server (node:http).
// REST analysis endpoints + OpenAI-compatible LM Studio proxy + MCP streamable HTTP.

import http from "node:http";
import { analyze, detect, strings, entropyProfile, scanSecrets } from "rea-remake-anything";
import { readFile } from "node:fs/promises";
import { handleMcpRequest } from "./mcp.js";

const LM_STUDIO = process.env.REA_LMSTUDIO_URL ?? "http://127.0.0.1:1234";
const OLLAMA = process.env.REA_OLLAMA_URL ?? "http://127.0.0.1:11434";
const MAX_BODY = 1024 * 1024;
const startedAt = Date.now();

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413, code: "body-too-large" });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400, code: "invalid-json" });
  }
}

async function lmStudioJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${LM_STUDIO}${path}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`LM Studio responded ${response.status}`);
    return { json: await response.json(), ok: true };
  } catch (error) {
    return { json: null, ok: false, reason: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

async function ollamaTags() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${OLLAMA}/api/tags`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Ollama responded ${response.status}`);
    const json = await response.json();
    return { ok: true, models: json.models ?? [] };
  } catch (error) {
    return { ok: false, models: [], reason: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

async function lmStudioIds() {
  const { json, ok } = await lmStudioJson("/v1/models");
  return new Set(ok ? (json?.data ?? []).map((m) => m.id) : []);
}

async function engineEndpoint(kind, body) {
  const target = body?.target;
  if (typeof target !== "string" || target.length === 0) {
    throw Object.assign(new Error("body must include a string `target` path"), { status: 400, code: "target-required" });
  }
  switch (kind) {
    case "analyze": return await analyze(target, { maxFindings: body.maxFindings ?? 300 });
    case "detect": return detect(await readFile(target), target);
    case "strings": return strings(await readFile(target), { minLength: 4, limit: 2000 });
    case "secrets": return scanSecrets(await readFile(target), { maxFindings: body.maxFindings ?? 300 });
    case "entropy": return entropyProfile(await readFile(target));
    default: throw new Error("unknown kind");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, mcp-session-id, mcp-protocol-version",
      });
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true, service: "rea-remake-api", version: "0.1.0", uptimeSec: Math.round((Date.now() - startedAt) / 1000) });
    }

    if (req.method === "POST" && ["/analyze", "/detect", "/strings", "/secrets", "/entropy"].includes(url.pathname)) {
      const body = await readJsonBody(req);
      const result = await engineEndpoint(url.pathname.slice(1), body);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && url.pathname === "/models") {
      const lms = await lmStudioJson("/api/v0/models");
      const ollama = await ollamaTags();
      return sendJson(res, 200, {
        lmStudioUp: lms.ok,
        lmStudioReason: lms.ok ? undefined : lms.reason,
        models: lms.json?.data ?? [],
        ollamaUp: ollama.ok,
        ollamaReason: ollama.ok ? undefined : ollama.reason,
        ollamaModels: ollama.models,
      });
    }

    if (req.method === "GET" && url.pathname === "/v1/models") {
      const lms = await lmStudioJson("/v1/models");
      const ollama = await ollamaTags();
      const data = [
        ...(lms.ok ? lms.json?.data ?? [] : []),
        ...ollama.models.map((m) => ({ id: m.name, object: "model", owned_by: "ollama" })),
      ];
      return sendJson(res, 200, {
        object: "list",
        data,
        lmStudioUp: lms.ok,
        lmStudioReason: lms.ok ? undefined : lms.reason,
        ollamaUp: ollama.ok,
        ollamaReason: ollama.ok ? undefined : ollama.reason,
      });
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const body = await readJsonBody(req);
      const lmsIds = await lmStudioIds();
      // Models LM Studio serves go to LM Studio; every other known model goes to Ollama.
      const useOllama = typeof body.model === "string" && !lmsIds.has(body.model);
      const base = useOllama ? OLLAMA : LM_STUDIO;
      const upstream = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!upstream.ok) {
        const text = await upstream.text();
        return sendError(res, upstream.status, useOllama ? "ollama-error" : "lmstudio-error", text.slice(0, 2000));
      }
      if (body.stream) {
        res.writeHead(upstream.status, { "content-type": "text/event-stream", "cache-control": "no-cache", "connection": "keep-alive" });
        for await (const chunk of upstream.body) res.write(chunk);
        return res.end();
      }
      const json = await upstream.json();
      return sendJson(res, 200, { ...json, backend: useOllama ? "ollama" : "lmstudio" });
    }

    if (req.method === "POST" && url.pathname === "/mcp") {
      return await handleMcpRequest(req, res);
    }

    return sendError(res, 404, "not-found", `no route for ${req.method} ${url.pathname}`);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    return sendError(res, status, error?.code ?? "internal-error", String(error?.message ?? error));
  }
});

const args = process.argv.slice(2);
const portArgIndex = args.indexOf("--port");
const port = portArgIndex >= 0 ? Number(args[portArgIndex + 1]) : Number(process.env.REA_API_PORT ?? 7310);

server.listen(port, "127.0.0.1", () => {
  console.log(`rea-remake-api listening on http://127.0.0.1:${port} (LM Studio: ${LM_STUDIO})`);
});

if (args.includes("--health-check")) {
  const check = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json()).catch(() => null);
  console.log(check?.ok === true ? "health ok" : "health FAILED");
  server.close();
  process.exit(check?.ok === true ? 0 : 1);
}
