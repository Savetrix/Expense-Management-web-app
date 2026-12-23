// The Payee box on money coming in (#56, 21 Dec): customers, as QuickBooks'
// own Payee box offers them.
//   GET  → { customers: LedgerCustomer[] }
//   POST { name } → { customer } (adds the customer in QuickBooks/Xero)
import { bankContext, errorResponse, fail, json } from "@/lib/bankFeeds/http";
import { adapterFor, ledgerErrorResponse } from "@/lib/bankFeeds/ledger";
import { getLedgerContext } from "@/lib/bankFeeds/ledger/backend";
import { LedgerError } from "@/lib/bankFeeds/ledger/types";
import { logEvent } from "@/lib/bankFeeds/store";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  const ctx = await bankContext(request, "code");
  if (ctx instanceof Response) return ctx;
  try {
    const ledger = await getLedgerContext(ctx.caller.accessToken, ctx.connection.id);
    const adapter = adapterFor(ledger.provider);
    return json({ customers: adapter.customers ? await adapter.customers(ledger) : [] });
  } catch (error) {
    if (error instanceof LedgerError) return ledgerErrorResponse(error);
    return errorResponse("customers", error);
  }
}

export async function POST(request: Request) {
  const ctx = await bankContext(request, "code");
  if (ctx instanceof Response) return ctx;
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) return fail(400, "Type the customer's name (up to 100 characters).");
  try {
    const ledger = await getLedgerContext(ctx.caller.accessToken, ctx.connection.id);
    const adapter = adapterFor(ledger.provider);
    if (!adapter.createCustomer) return fail(400, "This accounting software can't add customers from ScanTrix.");
    const customer = await adapter.createCustomer(ledger, name);
    await logEvent(ctx.db, { qbConnectionId: ctx.connection.id, actor: ctx.caller.userId, action: "bank.customer_created", detail: { customerId: customer.id, name: customer.name } });
    return json({ customer });
  } catch (error) {
    if (error instanceof LedgerError) return ledgerErrorResponse(error);
    return errorResponse("add customer", error);
  }
}
