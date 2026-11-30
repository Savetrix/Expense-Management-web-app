// SERVER-ONLY. The chat's audit trail (30 Nov): every successful write the
// chat makes is recorded as an event in the same store as the bank feeds'
// own audit log (bank_events, src/lib/bankFeeds/store.ts logEvent), with
// who asked, which tool and which records. Nothing is recorded when the
// store isn't set up on this server.
import { readStoreConfig } from "@/lib/bankFeeds/config";
import { readyDb } from "@/lib/bankFeeds/db";
import { logEvent } from "@/lib/bankFeeds/store";

/** The record ids and the invite's email/role: enough to say what changed, never the whole request. */
export function auditDetail(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const detail: Record<string, unknown> = { via: "chat", tool };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string" && (/Id$/.test(key) || (tool === "invite_team_member" && (key === "email" || key === "role")))) detail[key] = value;
  }
  // The role that was actually sent: the tool's default when none was given (tools.ts inviteTeamMember).
  if (tool === "invite_team_member" && !detail.role) detail.role = "accountant";
  return detail;
}

export function makeChatAuditor(qbConnectionId: string, userId: string) {
  return async (tool: string, args: Record<string, unknown>): Promise<void> => {
    const store = readStoreConfig();
    if (!store) return;
    const db = await readyDb(store.uri, store.dbName);
    await logEvent(db, { qbConnectionId, actor: userId, action: `chat.${tool}`, detail: auditDetail(tool, args) });
  };
}
