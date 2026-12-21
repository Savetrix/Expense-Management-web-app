// POST /api/agent/tools/:name — the dashboard chat's tools, for the MCP
// connector (17 Dec, Saurabh: the chat and Claude have the same tools and they
// behave the same way). The MCP server calls this with the person's own
// ScanTrix token and company; the tool runs the same code as in the chat
// (lib/chatbot/tools.ts callTool), with the same checks, the same "what will
// change" preview before any change, and the same "via Claude" audit entry.
// Body: { args?: object }. A change answers first with { confirmationRequired,
// preview, confirmationToken }; it runs when called again with that token in args.
// Answer: { result }, always 200 once the caller is known: a refused or failed
// tool is a result the AI reads, not an HTTP error.
import { randomUUID } from "node:crypto";

import { resolveChatUser } from "@/lib/chatHistory/identity";
import { makeChatAuditor } from "@/lib/chatbot/audit";
import { ConsumedOperations } from "@/lib/chatbot/consent";
import { callTool, TOOL_NAMES } from "@/lib/chatbot/tools";

export const runtime = "nodejs";
// Posting several lines goes one at a time (provider rate limits), as the bank post route.
export const maxDuration = 300;

// Best effort, per instance (as the chat route): bounds a runaway AI loop on one warm instance.
const WINDOW_MS = 60_000;
const MAX_CALLS = 60;
const calls = new Map<string, number[]>();
function limited(userId: string): boolean {
  const now = Date.now();
  const recent = (calls.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  calls.set(userId, recent);
  return recent.length > MAX_CALLS;
}

// shortcut: spent yeses are kept per warm instance (as the rate limit above); a replay that reaches
// another instance within the 10-minute ticket life would run again. Move to Mongo if that matters.
const TICKET_LIFE_MS = 10 * 60_000;
const spentTickets = new Map<string, number>();
function spent(ticket: string): boolean {
  const now = Date.now();
  for (const [t, at] of spentTickets) if (now - at > TICKET_LIFE_MS) spentTickets.delete(t);
  return spentTickets.has(ticket);
}
function spend(ticket: string): void {
  spentTickets.set(ticket, Date.now());
}

export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  if (!(TOOL_NAMES as readonly string[]).includes(name)) return Response.json({ error: "Unknown tool." }, { status: 404 });
  const accessToken = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!accessToken) return Response.json({ error: "Sign in to ScanTrix first." }, { status: 401 });
  const qbConnectionId = request.headers.get("x-qb-id")?.trim();
  if (!qbConnectionId) return Response.json({ error: "Pick a company first: connect QuickBooks or Xero in ScanTrix." }, { status: 400 });

  const identity = await resolveChatUser(accessToken);
  if (identity.kind === "unauthenticated") return Response.json({ error: "Your ScanTrix sign-in has expired.", code: "TOKEN_EXPIRED" }, { status: 401 });
  if (identity.kind === "unavailable") return Response.json({ error: "ScanTrix is busy just now. Try again in a minute." }, { status: 503 });
  if (limited(identity.userId)) return Response.json({ error: "Too many requests just now. Wait a minute and try again." }, { status: 429 });

  const body = (await request.json().catch(() => null)) as { args?: unknown } | null;
  const args = body?.args && typeof body.args === "object" && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};

  // A yes is spent once: the same confirmationToken sent again must not repeat the change.
  const ticket = typeof args.confirmationToken === "string" ? args.confirmationToken : undefined;
  if (ticket && spent(ticket)) {
    return Response.json({ result: { success: false, message: "That change was already done. Nothing was repeated." } });
  }

  const result = await callTool(name, args, accessToken, qbConnectionId, {
    channel: "mcp",
    requestId: randomUUID(),
    consumed: new ConsumedOperations(),
    appUrl: new URL(request.url).origin,
    audit: makeChatAuditor(qbConnectionId, identity.userId, "mcp"),
  });
  if (ticket && !(result as { confirmationRequired?: boolean }).confirmationRequired) spend(ticket);
  return Response.json({ result });
}
