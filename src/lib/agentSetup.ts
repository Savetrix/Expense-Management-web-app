// Connecting an AI app to ScanTrix through its MCP server (30 Nov): the link,
// the one-click install link for Cursor, the Claude Code command, and the
// text people paste into their AI agent so it does the setup itself (the
// "copy for your agent" pattern). Client-safe: no secrets, no tokens — sign-in
// always happens on ScanTrix's own page (OAuth).

export const MCP_SERVER_URL = process.env.NEXT_PUBLIC_MCP_SERVER_URL || "https://mcp.scantrix.ai/mcp";

const base64 = (text: string) => (typeof btoa === "function" ? btoa(text) : Buffer.from(text, "utf8").toString("base64"));

/** Cursor's documented one-click install link: base64 of the server's mcp.json entry (cursor.com/docs/context/mcp/install-links). */
export function cursorInstallLink(url = MCP_SERVER_URL): string {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=ScanTrix&config=${encodeURIComponent(base64(JSON.stringify({ url })))}`;
}

export const claudeCodeCommand = (url = MCP_SERVER_URL) => `claude mcp add --transport http scantrix ${url}`;

/** What the person pastes into their AI agent. Coding agents add the server themselves; chat apps walk the person through it. */
export function agentSetupPrompt(url = MCP_SERVER_URL): string {
  return [
    "Connect yourself to ScanTrix, my bookkeeping app, so you can work with my invoices, vendors and accounts.",
    "",
    "ScanTrix has a remote MCP server:",
    `- Name: ScanTrix`,
    `- URL: ${url}`,
    "- Transport: Streamable HTTP. Sign-in: OAuth. I sign in with my ScanTrix account in the browser; there is no API key.",
    "",
    "If you can add MCP servers yourself, do it now:",
    `- Claude Code: run \`${claudeCodeCommand(url)}\`, then run /mcp, choose scantrix and sign in.`,
    `- Cursor: add "scantrix": { "url": "${url}" } under "mcpServers" in ~/.cursor/mcp.json.`,
    `- VS Code: add "scantrix": { "type": "http", "url": "${url}" } under "servers" in your user mcp.json.`,
    "",
    "If you can't (for example in Claude.ai or ChatGPT), tell me these steps:",
    "- Claude: Settings > Connectors > Add custom connector. Name: ScanTrix. URL: the one above. Then Add, Connect, and sign in.",
    "- ChatGPT: Settings > Apps & Connectors > Advanced settings > turn on Developer mode. Create a connector named ScanTrix with the URL above, then sign in.",
    "",
    "When you're connected, check it works: show me my invoices that are pending review.",
    "Never ask me for my ScanTrix password in this chat. I only type it on ScanTrix's own sign-in page.",
  ].join("\n");
}
