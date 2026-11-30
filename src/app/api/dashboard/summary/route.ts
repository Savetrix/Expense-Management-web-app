// GET /api/dashboard/summary — the new Dashboard's data in one request (30 Nov):
//   { enabled, cards: [{ key, count, error, href }] }  (see src/lib/dashboard/pending.ts)
// GET /api/dashboard/summary?part=switch — only { enabled }: whether this company
//   has the new Dashboard and Invoices top row (per-company switch "newDashboard",
//   off unless switched on). Every role may ask; each card follows the person's role.
import { storeContext, errorResponse, json } from "@/lib/bankFeeds/http";
import { readFeatures } from "@/lib/bankFeeds/settings";
import { computePending } from "@/lib/dashboard/pending";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  // "paperwork" is the ability every role has, contributors included.
  const ctx = await storeContext(request, "paperwork");
  if (ctx instanceof Response) return ctx;
  try {
    const { newDashboard: enabled } = await readFeatures(ctx.db, ctx.connection.id);
    if (new URL(request.url).searchParams.get("part") === "switch" || !enabled) return json({ enabled });
    const summary = await computePending({ db: ctx.db, accessToken: ctx.caller.accessToken, connection: ctx.connection, bankFeedsOn: ctx.bankFeedsOn });
    return json({ enabled, ...summary });
  } catch (error) {
    return errorResponse("dashboard summary", error);
  }
}
