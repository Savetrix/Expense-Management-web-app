// SERVER-ONLY. Claude's audit trail (30 Nov; MCP too since 17 Dec): every
// successful write the dashboard chat or the MCP connector makes is recorded
// as an event in the same store as the bank feeds' own audit log
// (bank_events, src/lib/bankFeeds/store.ts logEvent), with who asked, which
// tool and which records, marked "via Claude" (source "claude", via.ts).
// Nothing is recorded when the store isn't set up on this server.
import { readStoreConfig } from "@/lib/bankFeeds/config";
import { readyDb } from "@/lib/bankFeeds/db";
import { logEvent } from "@/lib/bankFeeds/store";
import type { ClaudeChannel } from "@/lib/bankFeeds/via";

/** The record ids, the reimbursement kind, and the invited or removed person's email (and invite role): enough to say what changed, never the whole request. */
export function auditDetail(tool: string, args: Record<string, unknown>, channel: ClaudeChannel = "chat"): Record<string, unknown> {
  const detail: Record<string, unknown> = { via: "Claude", channel, tool };
  for (const [key, value] of Object.entries(args)) {
    const kept =
      /Id$/.test(key) ||
      key === "id" || // a reimbursement's id (approve / reject)
      key === "kind" || // claim or trip
      ((tool === "invite_team_member" || tool === "remove_team_member" || tool === "request_receipt") && key === "email") ||
      (tool === "invite_team_member" && key === "role");
    if (typeof value === "string" && kept) detail[key] = value;
  }
  // The role that was actually sent: the tool's default when none was given (tools.ts inviteTeamMember).
  if (tool === "invite_team_member" && !detail.role) detail.role = "accountant";
  return detail;
}

export function makeChatAuditor(qbConnectionId: string, userId: string, channel: ClaudeChannel = "chat") {
  return async (tool: string, args: Record<string, unknown>): Promise<void> => {
    const store = readStoreConfig();
    if (!store) return;
    const db = await readyDb(store.uri, store.dbName);
    await logEvent(db, { qbConnectionId, actor: userId, action: `${channel}.${tool}`, detail: auditDetail(tool, args, channel) });
  };
}
