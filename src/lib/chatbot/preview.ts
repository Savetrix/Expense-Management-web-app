// SERVER-ONLY. "Show what will change" (17 Dec, Saurabh): before Claude
// creates or changes anything, ScanTrix itself writes what will happen, in
// plain words and with real names, from the record as it is now. The same
// text goes to the dashboard chat's Confirm dialog and to the MCP connector,
// so the person reads the same thing in both. Never ids, never internals.
// A lookup that fails falls back to a plainer sentence: a preview must never
// be what stops the person from confirming.
import { accountNames, readLists } from "@/lib/bankFeeds/companyLists";
import { authorizeBank } from "@/lib/bankFeeds/door";
import { bankContext } from "@/lib/bankFeeds/http";
import { parseLedgerBillRef } from "@/lib/bankFeeds/ledger/types";
import type { TxnDoc } from "@/lib/bankFeeds/schema";
import { asRequest, lineName } from "./bankTools";
import { listPrepayments, listReimbursementsToApprove } from "./workTools";

/** Lookups that live in tools.ts (backend calls), passed in to keep the imports one way. */
export interface PreviewLookups {
  invoice(id: string): Promise<{ vendor?: string; invoiceNumber?: string; totalAmount?: number; amount?: number; currency?: string; posted?: boolean } | null>;
  vendorName(id: string): Promise<string | null>;
  taxName(id: string): Promise<string | null>;
  glName(id: string): Promise<string | null>;
}

const money = (amount: number | null | undefined, currency?: string | null) =>
  typeof amount === "number" ? `${Math.abs(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}` : "an unknown amount";

const lineText = (l: TxnDoc) => `${l.date}, ${lineName(l)}, ${l.amountCents < 0 ? "money out" : "money in"} ${money(l.amountCents / 100, l.currency)} (${l.accountLabel})`;

const quiet = async <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** "GL account Travel, vendor Uber, tax code HST" for the coding fields given. */
async function codingText(args: Record<string, unknown>, names: Map<string, string>, vendors: Map<string, string>, lookups: PreviewLookups): Promise<string[]> {
  const parts: string[] = [];
  const gl = str(args.glAccountId) ?? str(args.categoryId);
  if (gl) parts.push(`GL account: ${names.get(gl) ?? (await quiet(lookups.glName(gl))) ?? "the account picked"}`);
  const vendor = str(args.vendorId);
  if (vendor) parts.push(`vendor: ${vendors.get(vendor) ?? (await quiet(lookups.vendorName(vendor))) ?? "the vendor picked"}`);
  const tax = str(args.taxCodeId);
  if (tax) parts.push(`tax code: ${(await quiet(lookups.taxName(tax))) ?? "the tax code picked"}`);
  const payee = str(args.payee);
  if (payee) parts.push(`payee: ${payee}`);
  return parts;
}

async function bankPreview(name: string, args: Record<string, unknown>, accessToken: string, qbConnectionId: string, provider: string, lookups: PreviewLookups): Promise<string | null> {
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "view");
  if (ctx instanceof Response) return null;
  const one = async (id: unknown) => (typeof id === "string" ? ctx.db.txns.findOne({ _id: id, qbConnectionId, removedAt: null }) : null);
  const [names, lists] = await Promise.all([accountNames(ctx.db, qbConnectionId), readLists(ctx.db, qbConnectionId)]);
  const vendors = new Map((lists?.vendors ?? []).map((v) => [v.id, v.name]));

  if (name === "request_receipt") {
    const ids = Array.isArray(args.transactionIds) ? args.transactionIds.filter((x): x is string => typeof x === "string").slice(0, 200) : [];
    const lines = await ctx.db.txns.find({ qbConnectionId, _id: { $in: ids }, removedAt: null }).toArray();
    const shown = lines.slice(0, 5).map((l) => `- ${lineText(l)}`);
    return [`Ask ${str(args.email) ?? "a teammate"} for the receipt${lines.length === 1 ? "" : "s"} of ${lines.length} bank line${lines.length === 1 ? "" : "s"}:`, ...shown, ...(lines.length > 5 ? [`- and ${lines.length - 5} more`] : []), ...(str(args.note) ? [`Note: ${str(args.note)}`] : []), "They see the request in ScanTrix and can upload the receipts there."].join("\n");
  }
  if (name === "import_bank_statement") {
    const rows = Array.isArray(args.rows) ? (args.rows as { date?: string; amount?: number }[]) : [];
    const dates = rows.map((r) => r?.date).filter((d): d is string => typeof d === "string").sort();
    const ins = rows.reduce((t, r) => t + (typeof r?.amount === "number" && r.amount > 0 ? r.amount : 0), 0);
    const outs = rows.reduce((t, r) => t + (typeof r?.amount === "number" && r.amount < 0 ? -r.amount : 0), 0);
    return `Import ${rows.length} line${rows.length === 1 ? "" : "s"} into the bank account "${str(args.accountName) ?? "?"}"${dates.length ? `, dated ${dates[0]} to ${dates[dates.length - 1]}` : ""}: money in ${money(ins)}, money out ${money(outs)}. Lines already imported are skipped. Nothing goes to ${provider}: the lines wait in To review.`;
  }

  const line = await one(args.transactionId);
  if (!line) return null;
  const text = lineText(line);
  switch (name) {
    case "post_bank_line": {
      const coding = await codingText({ glAccountId: str(args.glAccountId) ?? line.glAccountId, vendorId: str(args.vendorId) ?? line.vendorId, taxCodeId: str(args.taxCodeId) ?? line.taxCodeId }, names, vendors, lookups);
      return `Post this bank line to ${provider}: ${text}.\n${coding.length ? `It is posted with ${coding.join(", ")}.` : ""}`.trim();
    }
    case "code_bank_line": {
      const coding = await codingText(args, names, vendors, lookups);
      return `Save on the bank line ${text}: ${coding.join(", ")}. Nothing is posted yet.`;
    }
    case "exclude_bank_line":
      return `Exclude the bank line ${text}. It won't go to ${provider}. It can be restored later.`;
    case "restore_bank_line":
      return `Put the bank line ${text} back in To review.`;
    case "match_bank_line_to_bill": {
      const ref = str(args.billId) ?? "";
      const ledger = parseLedgerBillRef(ref);
      const invoice = ledger ? null : await quiet(lookups.invoice(ref));
      const bill = invoice ? `the bill from ${invoice.vendor ?? "the vendor"}${invoice.invoiceNumber ? ` #${invoice.invoiceNumber}` : ""} (${money(invoice.totalAmount ?? invoice.amount, invoice.currency)})` : `the bill picked in ${provider}`;
      return `Match the bank line ${text} to ${bill}, and send it to ${provider} as the bill's payment.`;
    }
    case "mark_bank_line_transfer": {
      const other = await one(args.otherTransactionId);
      if (other) return `Mark these two lines as one transfer between your own accounts, and send one transfer entry to ${provider}:\n- ${text}\n- ${lineText(other)}`;
      return `Mark the bank line ${text} as a transfer ${line.amountCents < 0 ? "to" : "from"} "${str(args.otherAccount) ?? "?"}", and send it to ${provider}.`;
    }
    case "not_a_transfer": {
      const other = await one(args.otherTransactionId);
      return `Keep these lines apart: ScanTrix won't suggest them as a transfer again.\n- ${text}${other ? `\n- ${lineText(other)}` : ""}`;
    }
    case "link_bank_line_to_ledger_entry": {
      const entry = (line.ledgerCandidates ?? []).find((e) => e.key === args.entryKey);
      return `Link the bank line ${text} to ${entry ? `${entry.label}${entry.name ? ` (${entry.name})` : ""} dated ${entry.date}` : "the entry picked"}, which is already in ${provider}. Nothing new is posted.`;
    }
    default:
      return null;
  }
}

/** What will change, in plain words, for one change Claude is about to make. Never waits more than a few seconds. */
export async function describeChange(name: string, args: Record<string, unknown>, accessToken: string, qbConnectionId: string, lookups: PreviewLookups): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("Make the change described above."), 8000);
  });
  try {
    return await Promise.race([describeNow(name, args, accessToken, qbConnectionId, lookups), slow]);
  } finally {
    clearTimeout(timer);
  }
}

async function describeNow(name: string, args: Record<string, unknown>, accessToken: string, qbConnectionId: string, lookups: PreviewLookups): Promise<string> {
  const door = await quiet(authorizeBank(asRequest(accessToken, qbConnectionId), "paperwork"));
  const provider = door?.ok ? door.connection.providerName : "the accounting software";
  const company = door?.ok ? door.connection.name : "this company";
  try {
    const bank = await bankPreview(name, args, accessToken, qbConnectionId, provider, lookups);
    if (bank) return bank;
    switch (name) {
      case "update_invoice":
      case "post_invoice_to_qb":
      case "reject_invoice": {
        const inv = await quiet(lookups.invoice(str(args.invoiceId) ?? ""));
        const which = inv ? `the invoice from ${inv.vendor ?? "an unknown vendor"}${inv.invoiceNumber ? ` #${inv.invoiceNumber}` : ""} (${money(inv.totalAmount ?? inv.amount, inv.currency)})` : "this invoice";
        if (name === "reject_invoice") return `Reject ${which}.${str(args.reason) ? ` Reason: ${str(args.reason)}.` : ""} It won't be posted.`;
        const ed = (args.extractedData as Record<string, unknown>) ?? {};
        const changes = Object.entries(ed)
          .filter(([, v]) => v !== undefined && v !== null && typeof v !== "object")
          .slice(0, 8)
          .map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${v}`);
        const coding = await codingText(ed, new Map(), new Map(), lookups);
        // Sent lines replace all of the invoice's lines, so say so (M-31/M-33).
        const lines = Array.isArray(ed.lineItems) ? [`${ed.lineItems.length} line item${ed.lineItems.length === 1 ? "" : "s"} (replacing the invoice's lines)`] : [];
        const shown = changes.filter((c) => !/^(gl account id|tax code id|vendor id)/.test(c)).concat(coding, lines);
        if (name === "post_invoice_to_qb") {
          // The bill goes to args.vendorId, which can differ from the name scanned on the invoice (M-33).
          const vendor = await quiet(lookups.vendorName(str(args.vendorId) ?? ""));
          return `Post ${which} to ${provider} as a bill from ${vendor ? `the vendor "${vendor}"` : `a vendor ScanTrix couldn't find in ${provider}`}${shown.length ? `, with these changes: ${shown.join(", ")}` : ""}.`;
        }
        // A posted invoice's edit rewrites its bill in the accounting software (API "Edit posted invoice" branch).
        const after = inv?.posted ? ` It is already posted, so its bill in ${provider} changes too.` : inv ? " It isn't posted yet." : "";
        return `Change ${which}: ${shown.length ? shown.join(", ") : "the details given"}.${after}`;
      }
      case "create_vendor": {
        const coding = await codingText(args, new Map(), new Map(), lookups);
        return `Create the vendor "${str(args.displayName) ?? "?"}" in ${provider}${str(args.currency) ? `, currency ${str(args.currency)}` : ""}${coding.length ? `, ${coding.join(", ")}` : ""}.`;
      }
      case "update_vendor":
      case "deactivate_vendor":
      case "reactivate_vendor": {
        const vendor = (await quiet(lookups.vendorName(str(args.vendorId) ?? ""))) ?? "this vendor";
        if (name === "deactivate_vendor") return `Deactivate the vendor "${vendor}" in ${provider}. It is hidden, not deleted, and can be brought back.`;
        if (name === "reactivate_vendor") return `Bring the vendor "${vendor}" back in ${provider}.`;
        const fields = ["displayName", "currency", "email", "phone", "address"].filter((k) => str(args[k])).map((k) => `${k === "displayName" ? "name" : k}: ${str(args[k])}`);
        const coding = await codingText(args, new Map(), new Map(), lookups);
        return `Change the vendor "${vendor}" in ${provider}: ${[...fields, ...coding].join(", ") || "the details given"}.`;
      }
      case "create_gl_account":
        return `Create the GL account "${str(args.name) ?? "?"}" (${str(args.accountType) ?? "type not given"}${str(args.accountSubType) ? `, ${str(args.accountSubType)}` : ""}${str(args.code) ? `, code ${str(args.code)}` : ""}) in ${provider}.`;
      case "invite_team_member":
        return `Invite ${str(args.name) ?? "this person"} (${str(args.email) ?? "?"}) to ${company} as ${str(args.role) ?? "accountant"}. They get an email, and access to the company's books when they accept.`;
      case "remove_team_member":
        return `Remove ${str(args.email) ?? "this person"} from ${company}'s team. They lose access at once.`;
      case "approve_reimbursement":
      case "reject_reimbursement": {
        const list = (await quiet(listReimbursementsToApprove(accessToken, qbConnectionId))) as { claims?: { id?: string; person?: string | null; total?: number | null; currency?: string | null; month?: string | null }[]; trips?: { id?: string; person?: string | null; amount?: number | null; date?: string | null; km?: number | null }[] } | null;
        const claim = list?.claims?.find((c) => c.id === args.id);
        const trip = list?.trips?.find((t) => t.id === args.id);
        const what = claim ? `${claim.person ?? "the"}'s expense claim${claim.month ? ` for ${claim.month}` : ""} (${money(claim.total, claim.currency)})` : trip ? `${trip.person ?? "the"}'s mileage trip${trip.date ? ` on ${trip.date}` : ""} (${trip.km ?? "?"} km, ${money(trip.amount)})` : `this ${args.kind === "trip" ? "mileage trip" : "expense claim"}`;
        return name === "approve_reimbursement" ? `Approve ${what}. A bill goes to ${provider} and it waits to be paid.` : `Reject ${what}. Reason the claimant sees: ${str(args.reason) ?? "(none given)"}.`;
      }
      case "publish_prepayment": {
        const list = (await quiet(listPrepayments(accessToken, qbConnectionId, { status: "all" }))) as { prepayments?: { id?: string; vendor?: string | null; invoiceNumber?: string | null; total?: number | null; currency?: string | null; months?: number | null }[] } | null;
        const p = list?.prepayments?.find((x) => x.id === args.prepaymentId);
        return `Publish the prepayment schedule${p ? ` for ${p.vendor ?? "the vendor"}${p.invoiceNumber ? ` #${p.invoiceNumber}` : ""} (${money(p.total, p.currency)} over ${p.months ?? "?"} months)` : ""}. Its monthly journals go to ${provider}.`;
      }
      default:
        return `Make this change in ${company}.`;
    }
  } catch {
    return `Make this change in ${company}.`;
  }
}
