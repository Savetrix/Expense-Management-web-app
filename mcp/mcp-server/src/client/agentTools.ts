import type { SavetrixClient } from "./savetrixClient.js";

/**
 * Runs one of the dashboard chat's tools in the web app (POST /api/agent/tools/:name),
 * so Claude and the chat share one set of tools with the same checks, previews and
 * "via Claude" log. Goes through client.api, so the Bearer token, the company
 * (X-QB-Id) and the refresh on an expired token work as for every other call.
 */
export const callSharedTool = async (
  client: SavetrixClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> => {
  const { data } = await client.api.post(
    `${client.webUrl}/api/agent/tools/${encodeURIComponent(name)}`,
    { args },
    // Posting several bank lines goes one at a time; the web route allows 300 s.
    { timeout: 300_000 },
  );
  return (data as { result?: unknown })?.result ?? data;
};
