// POST /api/bank-transactions/email-list — { to, ids, note? } emails the bank
// lines on screen (#4, 21 Dec) to one address, with the list attached as CSV.
// The lines are re-read from the database for this company, never taken from
// the browser, so the email can't carry made-up text from our domain.
import { tabOf, TAB_LABEL } from "@/components/v2/bankTransactions/listView";
import { accountNames, readLists, shownCurrencies } from "@/lib/bankFeeds/companyLists";
import { BANK_EMAIL_ROW_CAP, bankExportRows, bankListEmail, type ExportLine } from "@/lib/bankFeeds/export";
import { bankContext, errorResponse, fail, json, readJson } from "@/lib/bankFeeds/http";
import { paperworkEmailConfig } from "@/lib/bankFeeds/paperwork";
import { toView } from "@/lib/bankFeeds/transactions";
import { listTaxCodes } from "@/lib/chatbot/tools";
import { isRateLimited } from "@/lib/customPlanEnquiry/abuse";
import { sendEmail } from "@/lib/email/send";
import { senderNameOf } from "@/lib/email/senderName";

export const runtime = "nodejs";
export const maxDuration = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  const ctx = await bankContext(request, "view");
  if (ctx instanceof Response) return ctx;
  const body = await readJson(request);
  const to = typeof body?.to === "string" ? body.to.trim() : "";
  if (!EMAIL_RE.test(to) || to.length > 254) return fail(400, "Enter one valid email address.");
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string" && x.length <= 64).slice(0, 5000) : [];
  if (ids.length === 0) return fail(400, "There are no lines to send.");
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) : "";
  const config = paperworkEmailConfig();
  if (!config) return fail(503, "Email isn't set up on this server.");

  try {
    const qb = ctx.connection.id;
    const docs = await ctx.db.txns.find({ qbConnectionId: qb, removedAt: null, _id: { $in: ids } }).toArray();
    if (docs.length === 0) return fail(400, "There are no lines to send.");
    // shortcut: in-memory per instance like the invoice list email; move to a shared store if abuse shows up
    if (isRateLimited(`bank-list:${ctx.caller.userId}`, Date.now(), 20, 86_400_000)) return fail(429, "You've reached today's limit of 20 list emails. Try again tomorrow.");

    const byId = new Map(docs.map((d) => [d._id, d]));
    const ordered = ids.map((id) => byId.get(id)).filter((d): d is NonNullable<typeof d> => Boolean(d));
    const [gl, lists, currencyOf, taxes] = await Promise.all([
      accountNames(ctx.db, qb),
      readLists(ctx.db, qb),
      shownCurrencies(ctx.db, qb, ordered),
      listTaxCodes(ctx.caller.accessToken, qb).catch(() => null),
    ]);
    const vendor = new Map((lists?.vendors ?? []).map((v) => [v.id, v.name]));
    const tax = new Map((taxes?.taxCodes ?? []).map((t) => [t.id, t.name]));
    const lines: ExportLine[] = ordered.map((d) => {
      const v = toView(d);
      return {
        date: d.date,
        account: d.accountLabel,
        description: v.description,
        payee: (d.vendorId && vendor.get(d.vendorId)) || d.payee || "",
        glAccount: d.status === "matched" ? "Match" : (d.glAccountId && gl.get(d.glAccountId)) || "",
        tax: (d.taxCodeId && tax.get(d.taxCodeId)) || "",
        amount: d.amountCents / 100,
        currency: currencyOf(d) ?? "",
        status: TAB_LABEL[tabOf(v as Parameters<typeof tabOf>[0])],
      };
    });
    const senderName = (await senderNameOf(ctx.caller.accessToken, qb, ctx.caller.userId)) ?? "A teammate";
    const mail = bankListEmail({ companyName: ctx.connection.name, senderName, note, rows: bankExportRows(lines.slice(0, BANK_EMAIL_ROW_CAP)), total: lines.length });
    const sent = await sendEmail(
      { from: config.from, to: [to], subject: mail.subject, text: mail.text, html: mail.html, attachments: [{ filename: `bank-lines-${new Date().toISOString().slice(0, 10)}.csv`, content: Buffer.from(mail.csv, "utf8").toString("base64") }] },
      config.apiKey,
    );
    if (!sent.ok) {
      console.error("[bank] email-list send", sent.reason);
      return fail(502, "The email couldn't be sent just now. Try again.");
    }
    return json({ sent: Math.min(lines.length, BANK_EMAIL_ROW_CAP) });
  } catch (error) {
    return errorResponse("email list", error);
  }
}
