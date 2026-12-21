// GET /api/invoices/:id/insights — the bank line that paid the invoice.
import { errorResponse, fail, json, storeContext } from "@/lib/bankFeeds/http";
import { bankInsight, fetchInvoice } from "@/lib/bankFeeds/invoiceInsights";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await storeContext(request, "view");
  if (ctx instanceof Response) return ctx;
  const { id } = await params;
  const found = await fetchInvoice(ctx.caller.accessToken, ctx.connection.id, id);
  if (!found.ok) {
    return found.status === 401
      ? fail(401, "Your session has expired. Sign in again.")
      : found.status === 404
        ? fail(404, "Invoice not found.")
        : fail(503, "ScanTrix couldn't read this invoice just now.");
  }
  try {
    return json({ bank: ctx.bankFeedsOn ? await bankInsight(ctx.db, ctx.connection.id, found.invoice) : null });
  } catch (error) {
    return errorResponse("invoice-insights", error);
  }
}
