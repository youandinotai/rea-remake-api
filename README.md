# rea-remake-api

The **API dev server** of the rea-remake stack. Zero-dependency Node HTTP server (pure `node:http`) on **127.0.0.1:7310**.

## What it serves

| Route | Purpose |
| --- | --- |
| `GET /health` | Liveness + uptime |
| `POST /analyze` `{target}` | Full engine report |
| `POST /detect` `/strings` `/secrets` `/entropy` | Single analyzers |
| `GET /models` | LM Studio models (from 127.0.0.1:1234) |
| `GET /v1/models` | OpenAI-compatible model list |
| `POST /v1/chat/completions` | OpenAI-compatible chat proxy to LM Studio (streaming SSE supported) |
| `POST /mcp` | MCP streamable-HTTP endpoint (JSON-RPC, session-aware) |

## Run

```powershell
npm install
node src/server.js              # port 7310
node src/server.js --port 7400
npm test                        # health check on a throwaway port
```

Environment: `REA_API_PORT` (default 7310), `REA_LMSTUDIO_URL` (default `http://127.0.0.1:1234`).

Read-only by design: wraps the engine, never executes targets. The `scripts/start-studio-stack.ps1` in the umbrella workspace starts it at logon.

## License

MIT
