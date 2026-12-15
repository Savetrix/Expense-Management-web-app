// GET /llms.txt — what ScanTrix is and how an AI agent connects to it, in the
// llms.txt format (llmstxt.org): a title, a one-line summary, then short
// sections of links. Agent-first onboarding (30 Nov): an agent that reads this
// can add the ScanTrix MCP server and knows the rules it must follow.
import { MCP_SERVER_URL, claudeCodeCommand, codexCommand } from "@/lib/agentSetup";
import { absoluteUrl } from "@/lib/seo";

export const dynamic = "force-static";

export function GET() {
  const body = `# ScanTrix

> ScanTrix is bookkeeping software for small businesses and bookkeepers. It scans invoices and receipts, codes them, posts them to QuickBooks Online or Xero, matches bank transactions to bills, and handles reimbursements and month-end prepayments. AI agents work with a person's ScanTrix data through the ScanTrix MCP server.

## Connect an AI agent (MCP)

AI agents: connect at ${MCP_SERVER_URL} (OAuth in the browser; never ask for a password or a token). Full steps for each app: [Connect an AI agent to ScanTrix](${absoluteUrl("/connect.md")}).

- MCP server: ${MCP_SERVER_URL}
- Transport: Streamable HTTP. Sign-in: OAuth 2.1 with dynamic client registration and PKCE. The person signs in with their own ScanTrix account; there is no API key.
- Claude Code: \`${claudeCodeCommand()}\`, then \`/mcp\` to sign in.
- Codex: \`${codexCommand()}\`, then \`codex mcp login scantrix\`.
- Cursor (~/.cursor/mcp.json): \`{ "mcpServers": { "scantrix": { "url": "${MCP_SERVER_URL}" } } }\`
- VS Code (mcp.json): \`{ "servers": { "scantrix": { "type": "http", "url": "${MCP_SERVER_URL}" } } }\`
- Claude.ai and ChatGPT: add a custom connector with the server URL above (ChatGPT needs Developer mode).

## What an agent can do

- What's pending: invoices to review, reimbursements waiting for the person's approval, month-end schedules to review.
- Invoices: list, read, upload, update, post to QuickBooks or Xero, reject.
- Vendors, GL accounts and tax codes: list, create, update, sync from the accounting software.
- Team: list members, invite a member, remove a member.
- Accounting connection: status, connect, disconnect. Subscription: plans and the current plan.

## Rules for agents

- Never ask the person for their ScanTrix password. Sign-in only happens on ScanTrix's own page.
- Ask the person before you post, reject, deactivate, invite, remove or disconnect anything.
- Work on one company at a time: the one the person picked.
- Amounts always have a currency. Do not add up amounts in different currencies.

## Pages

- [ScanTrix home](${absoluteUrl("/")}): what ScanTrix does and its plans.
- [FAQ](${absoluteUrl("/faq")}): common questions.
- [Blog](${absoluteUrl("/blog")}): bookkeeping guides.

## Optional

- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms and conditions](${absoluteUrl("/terms-and-conditions")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
