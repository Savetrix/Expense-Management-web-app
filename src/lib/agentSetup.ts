// Connecting an AI app to ScanTrix through its MCP server (30 Nov): the link,
// one-click install links, the commands for terminal agents, and the text
// people paste into their AI agent so it does the setup itself — the "Onboard
// your agent" pattern from vercel.com, made self-contained because chat apps
// may not fetch a playbook. Client-safe: no secrets, no tokens; sign-in always
// happens on ScanTrix's own page (OAuth). Sources for every client step are in
// the 30 Nov research notes: Claude (claude.com/docs/connectors), Claude Code
// (code.claude.com/docs/en/mcp), Codex (learn.chatgpt.com/docs/extend/mcp),
// Cursor (cursor.com/docs/mcp), VS Code and Cursor links as published by
// vercel.com and docs.stripe.com/mcp, add-mcp (npm add-mcp, by Neon).

export const MCP_SERVER_URL = process.env.NEXT_PUBLIC_MCP_SERVER_URL || "https://mcp.scantrix.ai/mcp";

const base64 = (text: string) => (typeof btoa === "function" ? btoa(text) : Buffer.from(text, "utf8").toString("base64"));

/** Cursor's one-click install link: base64 of the server's mcp.json entry. */
export function cursorInstallLink(url = MCP_SERVER_URL): string {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=scantrix&config=${encodeURIComponent(base64(JSON.stringify({ url })))}`;
}

/** VS Code's one-click install link (through vscode.dev, so it works from any browser). */
export function vscodeInstallLink(url = MCP_SERVER_URL): string {
  return `https://vscode.dev/redirect/mcp/install?name=scantrix&config=${encodeURIComponent(JSON.stringify({ type: "http", url }))}`;
}

/** Claude's own "add custom connector" screen, filled in; the person checks it and clicks Add. */
export function claudeConnectorLink(url = MCP_SERVER_URL): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ScanTrix&connectorUrl=${encodeURIComponent(url)}`;
}

export const claudeCodeCommand = (url = MCP_SERVER_URL) => `claude mcp add --transport http --scope user scantrix ${url}`;
export const codexCommand = (url = MCP_SERVER_URL) => `codex mcp add scantrix --url ${url}`;
export const anyAgentCommand = (url = MCP_SERVER_URL) => `npx -y add-mcp ${url} -g`;

/** A read-only tool the agent calls to prove the connection works. */
const CHECK_TOOL = "savetrix_qb_connections";

/** What the person pastes into their AI agent. Coding agents set themselves up; chat apps walk the person through it. */
export function agentSetupPrompt(url = MCP_SERVER_URL): string {
  return [
    "Connect me to ScanTrix, my bookkeeping app, so you can work with my invoices, vendors and accounts.",
    `Its MCP server is ${url}. It is remote (Streamable HTTP) and I sign in with OAuth in my browser. There is no API key.`,
    "",
    "If you can run terminal commands or edit config files, do the setup yourself, for my user only. Merge into any existing config and keep my other servers:",
    `- Claude Code: ${claudeCodeCommand(url)}  (then I run /mcp, choose scantrix and sign in)`,
    `- Codex: ${codexCommand(url)}  (then: codex mcp login scantrix)`,
    `- Cursor: merge {"mcpServers":{"scantrix":{"url":"${url}"}}} into ~/.cursor/mcp.json  (then I click "Needs login")`,
    `- VS Code: run "MCP: Add Server", choose HTTP, enter the URL above, and choose Global.`,
    `- Any other agent: ${anyAgentCommand(url)}`,
    "",
    "If you are a chat app and can't change your own settings, say so and walk me through it:",
    `- Claude: open ${claudeConnectorLink(url)} and click Add. Then click Connect on the ScanTrix connector: a ScanTrix sign-in window opens. If nothing opens, the browser blocked the pop-up: allow pop-ups for claude.ai (Safari blocks them by default) and click Connect again. Finish signing in in the same browser.`,
    "- ChatGPT: in Settings, add a custom MCP server (connector) with the URL above and OAuth sign-in. Some plans need Developer mode, or an admin to allow it.",
    "",
    `Then call the read-only tool ${CHECK_TOOL} and tell me which companies I can use. (ScanTrix used to be called Savetrix, so its tools start with "savetrix_"; that is expected.)`,
    "Never ask for my password or a token. Ask me before you post, reject, invite or remove anyone, or change my plan.",
    "Check that the server URL is exactly the one above before you connect.",
  ].join("\n");
}

/** The same setup as a page an agent can fetch (GET /connect.md), like Vercel's get-started.md. */
export function connectPlaybook(url = MCP_SERVER_URL): string {
  return [
    "# Connect an AI agent to ScanTrix",
    "",
    "ScanTrix is bookkeeping software: it scans invoices, posts them to QuickBooks Online or Xero, and matches bank transactions.",
    "This page tells an AI agent how to connect to a person's ScanTrix account through the ScanTrix MCP server.",
    "",
    "## Steps",
    "",
    agentSetupPrompt(url),
    "",
    "## One-click links",
    "",
    `- Cursor: ${cursorInstallLink(url)}`,
    `- VS Code: ${vscodeInstallLink(url)}`,
    `- Claude: ${claudeConnectorLink(url)}`,
    "",
  ].join("\n");
}
