// /api/invoices/email-list — POST { to, invoiceIds, note? } emails
// the invoice list (#6) to one address. The rows are re-read from the backend
// with the caller's own token, never taken from the browser.
import { authorizeBank } from "@/lib/bankFeeds/door";
import { fail, json, readJson } from "@/lib/bankFeeds/http";
import { paperworkEmailConfig } from "@/lib/bankFeeds/paperwork";
import { isRateLimited } from "@/lib/customPlanEnquiry/abuse";
import { listInvoices } from "@/lib/dashboard/pending";
import { sendEmail } from "@/lib/email/send";
import { senderNameOf } from "@/lib/email/senderName";
import { EMAIL_ROW_CAP, invoiceExportRows, invoiceListEmail } from "@/lib/invoiceExport";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";

export const runtime = "nodejs";
export const maxDuration = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  const door = await authorizeBank(request, "view");
  if (!door.ok) return fail(door.status, door.status === 403 && door.error.startsWith("Your role") ? "Your role can't email invoice lists." : door.error);

  const body = await readJson(request);
  const to = typeof body?.to === "string" ? body.to.trim() : "";
  if (!EMAIL_RE.test(to) || to.length > 254) return fail(400, "Enter one valid email address.");
  const ids = Array.isArray(body?.invoiceIds) ? body.invoiceIds.filter((x): x is string => typeof x === "string").slice(0, 5000) : [];
  if (ids.length === 0) return fail(400, "There are no invoices to send.");
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) : "";

  const config = paperworkEmailConfig();
  if (!config) return fail(503, "Email isn't set up on this server.");

  let all: InvoiceRecord[];
  try {
    // The backend returns full invoice docs; ListedInvoice only names the fields the dashboard reads.
    all = (await listInvoices(door.caller.accessToken, door.connection.id)) as InvoiceRecord[];
  } catch (error) {
    console.error("[invoices] email-list load", error instanceof Error ? error.message : error);
    return fail(502, "ScanTrix couldn't load the invoices just now. Try again.");
  }
  // Only this company's invoices, in the order the screen showed them.
  const byId = new Map(all.map((inv) => [inv._id, inv]));
  const matched = ids.map((id) => byId.get(id)).filter((inv): inv is InvoiceRecord => Boolean(inv));
  if (matched.length === 0) return fail(400, "There are no invoices to send.");

  // shortcut: in-memory per instance like chat/enquiry, not shared across instances; move to a shared store if abuse shows up
  // The limiter records every attempt (blocked and failed sends too), so the 24h window rolls from the latest attempt.
  if (isRateLimited(`invoice-list:${door.caller.userId}`, Date.now(), 20, 86_400_000)) {
    return fail(429, "You've reached today's limit of 20 invoice-list emails. Try again tomorrow.");
  }

  const senderName = (await senderNameOf(door.caller.accessToken, door.connection.id, door.caller.userId)) ?? "A teammate";
  const mail = invoiceListEmail({
    companyName: door.connection.name,
    senderName,
    note,
    rows: invoiceExportRows(matched.slice(0, EMAIL_ROW_CAP)),
    total: matched.length,
  });
  const sent = await sendEmail({ from: config.from, to: [to], ...mail }, config.apiKey);
  if (!sent.ok) {
    console.error("[invoices] email-list send", sent.reason);
    return fail(502, "The email couldn't be sent just now. Try again.");
  }
  return json({ sent: Math.min(matched.length, EMAIL_ROW_CAP) });
}
