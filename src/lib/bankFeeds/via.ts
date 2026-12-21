// SERVER-ONLY. "via Claude" (17 Dec, Saurabh): while the dashboard chat or the
// MCP connector runs a tool, every audit event written (logEvent in store.ts)
// is marked as made through Claude, whichever code writes it.
import { AsyncLocalStorage } from "node:async_hooks";

export type ClaudeChannel = "chat" | "mcp";

const current = new AsyncLocalStorage<ClaudeChannel>();

/** Runs fn with every audit event it writes marked "via Claude" (and which app). */
export const viaClaude = <T>(channel: ClaudeChannel, fn: () => Promise<T>): Promise<T> => current.run(channel, fn);

export const claudeChannel = (): ClaudeChannel | undefined => current.getStore();
