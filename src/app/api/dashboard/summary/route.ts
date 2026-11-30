// GET /api/dashboard/summary — the new Dashboard's data in one request (30 Nov):
//   { enabled, cards: [{ key, count, error, href, items }], charts }
//   (see src/lib/dashboard/pending.ts and charts.ts; the invoices are read once for both)
// GET /api/dashboard/summary?part=switch — only { enabled }: whether this company
//   has the new Dashboard and Invoices top row (per-company switch "newDashboard",
//   off unless switched on). Every role may ask; each card follows the person's role.
import { storeContext, errorResponse, json } from "@/lib/bankFeeds/http";
import { readFeatures } from "@/lib/bankFeeds/settings";
import { computeCharts } from "@/lib/dashboard/charts";
import { computePending, listInvoices, once } from "@/lib/dashboard/pending";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  // "paperwork" is the ability every role has, contributors included.
  const ctx = await storeContext(request, "paperwork");
  if (ctx instanceof Response) return ctx;
  try {
    const { newDashboard: enabled } = await readFeatures(ctx.db, ctx.connection.id);
    if (new URL(request.url).searchParams.get("part") === "switch" || !enabled) return json({ enabled });
    const invoices = once(() => listInvoices(ctx.caller.accessToken, ctx.connection.id));
    const base = { db: ctx.db, connection: ctx.connection, bankFeedsOn: ctx.bankFeedsOn, invoices };
    const [summary, charts] = await Promise.all([
      computePending({ ...base, accessToken: ctx.caller.accessToken, userId: ctx.caller.userId }),
      computeCharts(base),
    ]);
    return json({ enabled, ...summary, charts });
  } catch (error) {
    return errorResponse("dashboard summary", error);
  }
}
