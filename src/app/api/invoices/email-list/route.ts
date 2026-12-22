// /api/invoices/email-list — POST { to, invoiceIds, note? } emails
// the invoice list (#6) to one address. The rows are re-read from the backend
// with the caller's own token, never taken from the browser.
import { SAVETRIX_API_BASE_URL } from "@/lib/bankFeeds/config";
import { authorizeBank } from "@/lib/bankFeeds/door";
import { fail, json, readJson } from "@/lib/bankFeeds/http";
import { paperworkEmailConfig } from "@/lib/bankFeeds/paperwork";
import { isRateLimited } from "@/lib/customPlanEnquiry/abuse";
import { listInvoices } from "@/lib/dashboard/pending";
import { sendEmail } from "@/lib/email/send";
import { EMAIL_ROW_CAP, invoiceExportRows, invoiceListEmail } from "@/lib/invoiceExport";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";

export const runtime = "nodejs";
export const maxDuration = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type MemberUser = { _id?: string; firstName?: string; lastName?: string; email?: string };

// The sender's name as the backend has it (the company's member list), never
// from the browser: the email says "<name> sent you", so a typed name could
// impersonate anyone. null when the list can't be read.
async function senderNameOf(accessToken: string, qbConnectionId: string, userId: string): Promise<string | null> {
  try {
    const res = await fetch(`${SAVETRIX_API_BASE_URL}/qb-connections/${encodeURIComponent(qbConnectionId)}/members`, {
      headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = ((await res.json().catch(() => null)) as { data?: { owner?: { userId?: MemberUser }; members?: { userId?: MemberUser }[] } } | null)?.data;
    const user = [data?.owner, ...(data?.members ?? [])].map((m) => m?.userId).find((u) => u && typeof u === "object" && u._id === userId);
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email?.trim();
    return name ? name.slice(0, 80) : null;
  } catch {
    return null;
  }
}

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
