---
name: rea-api
description: Use this skill to build against or drive the rea-remake API dev server (localhost:7310) — REST analysis endpoints, health checks, LM Studio model listing, and the OpenAI-compatible chat proxy. Use when a task needs programmatic or HTTP access to rea analysis, or a local OpenAI-compatible endpoint.
---

# REA-API dev server

`repos/rea-remake-api` is a zero-dependency Node HTTP dev server (pure `node:http`, port 7310 by default) that fronts the rea-remake-anything engine and the LM Studio dev server.

## Start it

```powershell
node src/server.js              # port 7310
node src/server.js --port 7400  # custom port
```

The DSH startup task (`scripts/start-studio-stack.ps1`) starts it automatically at logon.

## Endpoints

- `GET /health` → `{ ok: true, version, uptimeSec }`.
- `POST /analyze` body `{ "target": "C:\\path\\file" }` → full engine report (same shape as CLI `rea analyze`).
- `POST /detect` / `POST /strings` / `POST /secrets` / `POST /entropy` — single-analyzer endpoints, same `{ target }` body.
- `GET /models` → LM Studio models plus every Ollama model (`http://127.0.0.1:11434/api/tags`), with `lmStudioUp` / `ollamaUp` flags.
- `GET /v1/models` → OpenAI-compatible merged list: LM Studio models first, then Ollama tags.
- `POST /v1/chat/completions` → OpenAI-compatible chat; models LM Studio serves route to LM Studio, **every other model routes to Ollama** automatically (`stream: true` forwarded as SSE; the response carries `backend: "lmstudio" | "ollama"`).
- `POST /mcp` → MCP streamable-HTTP endpoint (JSON-RPC, session-aware); DSH connects to it as the `rea-api` MCP server.

## Conventions

- All responses are JSON; errors use `{ error: { code, message } }` with proper status codes.
- The API never executes targets and never reads outside requested files — it wraps the read-only engine.
- When the API is up but LM Studio is not, `/models` still returns 200 with an empty list and `lmStudioUp: false`.

## Layout

- `repos/rea-remake-api/src/server.js` — HTTP routes, body parsing, proxies.
- `repos/rea-remake-api/src/mcp.js` — MCP streamable-HTTP endpoint glue.
- Repo: <https://github.com/youandinotai/rea-remake-api>.
