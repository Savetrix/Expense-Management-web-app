// GET /api/bank-transactions/open-invoices — customer invoices in QuickBooks/Xero
// with money still owed, dated in the last year (#55, 21 Dec). The bank page
// offers them as match candidates for money coming in, as bills are for money
// going out. Answer: { invoices: OpenInvoice[] } ([] when the provider can't say).
import { bankContext, errorResponse, json } from "@/lib/bankFeeds/http";
import { adapterFor, ledgerErrorResponse } from "@/lib/bankFeeds/ledger";
import { getLedgerContext } from "@/lib/bankFeeds/ledger/backend";
import { LedgerError } from "@/lib/bankFeeds/ledger/types";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  const ctx = await bankContext(request, "code");
  if (ctx instanceof Response) return ctx;
  try {
    const ledger = await getLedgerContext(ctx.caller.accessToken, ctx.connection.id);
    const adapter = adapterFor(ledger.provider);
    return json({ invoices: adapter.openInvoices ? await adapter.openInvoices(ledger) : [] });
  } catch (error) {
    if (error instanceof LedgerError) return ledgerErrorResponse(error);
    return errorResponse("open invoices", error);
  }
}
