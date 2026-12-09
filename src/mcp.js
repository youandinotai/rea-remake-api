// rea-remake-api — minimal MCP streamable-HTTP endpoint (JSON-RPC 2.0).
// Implements the MCP lifecycle + tools/list + tools/call without dependencies.

import { analyze, detect, strings, entropyProfile, scanSecrets } from "rea-remake-anything";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "rea-api", version: "0.1.0" };

const TOOLS = [
  {
    name: "rea_analyze",
    description: "Run the full rea-remake analysis on one file: type detection, strings, entropy, secrets, and PE/ELF headers. Returns a structured JSON report.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path of the file to analyze." },
        maxFindings: { type: "integer", description: "Maximum secret findings to return (default 300)." },
      },
      required: ["path"],
    },
  },
  {
    name: "rea_strings",
    description: "Extract printable ASCII and UTF-16LE strings from a file with byte offsets.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path of the file." } },
      required: ["path"],
    },
  },
  {
    name: "rea_secrets",
    description: "Scan a file for credentials, API keys, tokens, URLs, emails, and IPs. Critical/high values are masked.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path of the file." },
        maxFindings: { type: "integer", description: "Maximum findings (default 300)." },
      },
      required: ["path"],
    },
  },
  {
    name: "rea_entropy",
    description: "Compute the Shannon entropy profile of a file: whole-file entropy, packed-chunk ratio, and a verdict.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path of the file." } },
      required: ["path"],
    },
  },
  {
    name: "rea_detect",
    description: "Detect the file type from magic bytes and heuristics (PE, ELF, Mach-O, archives, images, scripts, text).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path of the file." } },
      required: ["path"],
    },
  },
  {
    name: "rea_list_models",
    description: "List the models currently served by the LM Studio dev server at 127.0.0.1:1234.",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callTool(name, args) {
  switch (name) {
    case "rea_analyze": return { content: [{ type: "text", text: JSON.stringify(await analyze(args.path, { maxFindings: args.maxFindings ?? 300 }), null, 2) }] };
    case "rea_strings": return { content: [{ type: "text", text: JSON.stringify(strings(await readFile(args.path)), null, 2) }] };
    case "rea_secrets": return { content: [{ type: "text", text: JSON.stringify(scanSecrets(await readFile(args.path), { maxFindings: args.maxFindings ?? 300 }), null, 2) }] };
    case "rea_entropy": return { content: [{ type: "text", text: JSON.stringify(entropyProfile(await readFile(args.path)), null, 2) }] };
    case "rea_detect": return { content: [{ type: "text", text: JSON.stringify(detect(await readFile(args.path), args.path), null, 2) }] };
    case "rea_list_models": {
      try {
        const [lms, ollama] = await Promise.all([
          fetch("http://127.0.0.1:1234/v1/models", { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null),
          fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null),
        ]);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              lmStudioUp: lms != null,
              lmStudioModels: lms?.data ?? [],
              ollamaUp: ollama != null,
              ollamaModels: ollama?.models ?? [],
            }, null, 2),
          }],
        };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify({ error: String(error?.message ?? error) }, null, 2) }], isError: false };
      }
    }
    default: throw new Error(`unknown tool: ${name}`);
  }
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

async function handleJsonRpc(request, sessionId) {
  const { method, params, id } = request;
  switch (method) {
    case "initialize":
      return { result: rpcResult(id, {
        protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      }), newSessionId: sessionId ?? randomUUID() };
    case "notifications/initialized":
      return { result: null, notify: true };
    case "notifications/cancelled":
      return { result: null, notify: true };
    case "tools/list":
      return { result: rpcResult(id, { tools: TOOLS }) };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return { result: rpcError(id, -32602, `unknown tool: ${params?.name}`) };
      try {
        const outcome = await callTool(tool.name, params?.arguments ?? {});
        return { result: rpcResult(id, outcome) };
      } catch (error) {
        const text = String(error?.message ?? error);
        return { result: rpcResult(id, { content: [{ type: "text", text: `Error: ${text}` }], isError: true }) };
      }
    }
    case "ping":
      return { result: rpcResult(id, {}) };
    default:
      return { result: rpcError(id, -32601, `method not found: ${method}`) };
  }
}

/**
 * Handle one POST /mcp request: JSON-RPC over streamable HTTP with sessions.
 */
export async function handleMcpRequest(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let request;
  try {
    request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    return res.end(JSON.stringify(rpcError(null, -32700, "parse error")));
  }
  const sessionId = req.headers["mcp-session-id"];
  const { result, newSessionId, notify } = await handleJsonRpc(request, sessionId);

  if (notify) {
    res.writeHead(202, { "content-type": "application/json" });
    return res.end();
  }

  const headers = { "content-type": "application/json" };
  if (newSessionId) headers["mcp-session-id"] = newSessionId;
  res.writeHead(200, headers);
  res.end(JSON.stringify(result));
}

export { TOOLS };
