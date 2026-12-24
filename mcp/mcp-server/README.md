# Savetrix MCP Server

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant
(Claude Desktop, Claude Code, or any MCP-capable client) operate the Savetrix /
ScanTrix invoice app on your behalf — reading data, and with explicit
confirmation, writing it: uploading and posting invoices to QuickBooks,
managing vendors, GL accounts, tax codes, team members, and your subscription.

## Prerequisites

- Node.js >= 20.6
- A Savetrix account (the server authenticates as you using the app's login)

## Install & build

```
cd mcp-server
npm install
npm run build
```

## Authenticate

The server acts as a Savetrix user. Configure one of:

1. Env vars in `mcp-server/.env` (copy `.env.example`):

   ```
   SAVETRIX_EMAIL=you@company.com
   SAVETRIX_PASSWORD=your-password
   ```

2. (Removed 17 Dec: the `savetrix_login` tool. The remote connector signs in when the
   AI app connects; a local install uses option 1 or 3.)

3. Or set `SAVETRIX_ACCESS_TOKEN` / `SAVETRIX_REFRESH_TOKEN` to an existing
   session's tokens.

## Run for Claude Desktop / Claude Code (stdio)

```
node dist/index.js
```

Add to `claude_desktop_config.json` (see `claude_desktop_config.example.json`),
or in Claude Code:

```
claude mcp add savetrix -- node C:\path\to\mcp-server\dist\index.js
```

## Run as a remote server (streamable HTTP)

```
node dist/index.js --http --port 8000
```

Protect it with an API key:

```
SAVETRIX_MCP_API_KEY=some-long-random-secret
```

Every `/mcp` request must then send `Authorization: Bearer <key>`. Without a
key the server listens on 127.0.0.1 only. Terminate
TLS at your load balancer / proxy. A single instance serves one Savetrix user;
run one instance per user for multi-tenant, or add MCP OAuth later.

## Available tools

All tools are prefixed `savetrix_`. Since 17 Dec most of them are the web app's
dashboard chat tools (generated into `src/tools/shared.generated.ts` by
`npm run mcp:tools` in the web app) and run there through
`POST /api/agent/tools/:name`, so the chat and the AI app share one tool set
with the same checks. A change answers first with a preview and a
`confirmationToken`; it runs only when called again with that token, after the
person said yes. The MCP adds sign-out, invoice upload, company and plan tools.

See `docs/superpowers/specs/2026-07-31-savetrix-mcp-server-design.md` for the
full tool inventory and API contracts.

## Safety

- Nothing happens without your login — the server acts only as your account.
- Write actions are gated: destructive ones need an explicit `confirm: true`.
- Vendors are deactivated (restorable), not deleted.
- Every call uses the same secure Bearer-token + refresh flow as the web app.

## Development

```
npm run typecheck   # tsc --noEmit
npm run test        # node:test unit tests (no live API)
npm run build       # tsc emit -> dist/
npm run smoke       # MCP initialize + tools/list handshake against dist/
```

The verification gate is build + tests + smoke. Live end-to-end testing against
`api.savetrix.com` is a manual step.
