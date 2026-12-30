import { invoiceClaims, ledgerInvoicesRef, matchParts } from "@/lib/bankFeeds/ledger/types";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";

import type { BankTransaction, InvoiceCandidate } from "./types";

const DAY_MS = 86_400_000;

/** Open bills read from QuickBooks/Xero, as candidates; a bill ScanTrix already lists (same bill id) is left out. */
export function withLedgerBills(candidates: InvoiceCandidate[], bills: readonly { billId: string; vendorId: string; vendorName: string; number: string; date: string; balance: number }[]): InvoiceCandidate[] {
  const known = new Set(candidates.map((c) => c.billId).filter(Boolean));
  const extra = bills
    .filter((b) => !known.has(b.billId))
    .map((b) => ({ id: `ledger:${b.billId}:${b.vendorId}`, vendor: b.vendorName || "Unknown vendor", number: b.number, date: b.date, total: b.balance, billId: b.billId, glAccountId: null, taxCodeId: null }));
  return [...candidates, ...extra];
}

/** Open customer invoices from QuickBooks/Xero as candidates for money coming in (#55, 21 Dec). */
export function withLedgerInvoices(
  candidates: InvoiceCandidate[],
  invoices: readonly { invoiceId: string; customerId: string; customerName: string; number: string; date: string; balance: number; total?: number | null; currency?: string | null }[],
): InvoiceCandidate[] {
  return [
    ...candidates,
    ...invoices.map((i) => ({
      id: `ledgerinv:${i.invoiceId}:${i.customerId}`,
      kind: "invoice" as const,
      vendor: i.customerName || "Unknown customer",
      number: i.number,
      date: i.date,
      total: i.balance,
      fullTotal: i.total ?? i.balance,
      billId: i.invoiceId,
      glAccountId: null,
      taxCodeId: null,
      customerId: i.customerId,
      currency: i.currency ?? null,
    })),
  ];
}

/**
 * Customer invoices with what is left of them: one invoice can have several
 * payments (Saurabh, 30 Dec), so the money of lines matched to it but not sent
 * yet is taken off what QuickBooks/Xero says is owed. `exceptId`: the line
 * being matched, whose own money isn't counted against it.
 */
export function invoicesLeft(candidates: InvoiceCandidate[], lines: readonly Pick<BankTransaction, "id" | "status" | "matchedInvoiceId" | "amount" | "postingStatus">[], exceptId?: string): InvoiceCandidate[] {
  const claims = invoiceClaims(lines.filter((l) => l.id !== exceptId && l.status === "matched" && l.postingStatus !== "posted").map((l) => ({ ref: l.matchedInvoiceId, cents: cents(l.amount) })));
  if (claims.size === 0) return candidates;
  return candidates.map((c) => (c.kind === "invoice" && c.billId && claims.has(c.billId) ? { ...c, total: Math.max(0, cents(c.total) - (claims.get(c.billId) as number)) / 100 } : c));
}

/** Who owes a customer invoice. */
export const customerOf = (c: Pick<InvoiceCandidate, "id" | "customerId">) => c.customerId ?? c.id.split(":")[2];

/** The bills or invoices a saved match covers (several invoices of one customer, 23 Dec). */
export function matchedInvoices(ref: string | null | undefined, byId: ReadonlyMap<string, InvoiceCandidate>): InvoiceCandidate[] {
  return ref ? matchParts(ref).flatMap((p) => byId.get(p) ?? []) : [];
}

/** A match in a few words: "#INV2026-009 + 1 more". */
export function matchLabel(ref: string | null | undefined, byId: ReadonlyMap<string, InvoiceCandidate>): string | null {
  const [first, ...rest] = matchedInvoices(ref, byId);
  if (!first) return null;
  return `${first.number ? `#${first.number}` : first.vendor}${rest.length ? ` + ${rest.length} more` : ""}`;
}

const cents = (n: number | null | undefined) => Math.round((n ?? 0) * 100);

/** Part of the invoice is paid already, or matched to another line. */
export const isPartPaid = (c: Pick<InvoiceCandidate, "total" | "fullTotal">) => c.total !== null && c.fullTotal != null && cents(c.total) < cents(c.fullTotal);

/**
 * The money-in Match box, like QuickBooks (Saurabh, 23 Dec): the ticked invoices against
 * the bank amount. Match turns on only when the difference is zero; one invoice for less
 * than it owes is a part payment, which the person confirms.
 */
export function invoiceMatchCheck(
  txn: Pick<BankTransaction, "amount">,
  ticked: readonly InvoiceCandidate[],
  bankCurrency: string | null,
): { bank: number; selected: number; difference: number; canMatch: boolean; partPayment: boolean; reason: string | null; ref: string | null } {
  const bank = cents(Math.abs(txn.amount));
  const selected = ticked.reduce((sum, c) => sum + cents(c.total), 0);
  const out = { bank: bank / 100, selected: selected / 100, difference: (bank - selected) / 100, canMatch: false, partPayment: false, ref: null as string | null };
  if (ticked.length === 0) return { ...out, reason: "Tick the invoice this payment is for." };
  const customers = new Set(ticked.map(customerOf));
  if (customers.size > 1) return { ...out, reason: "All the invoices must be from one customer." };
  const other = bankCurrency ? ticked.find((c) => c.currency && c.currency.toUpperCase() !== bankCurrency.toUpperCase()) : undefined;
  if (other) return { ...out, reason: `Invoice ${other.number ? `#${other.number} ` : ""}is in ${other.currency?.toUpperCase()}, but this bank account is in ${bankCurrency?.toUpperCase()}. A payment can't change currency.` };
  const ref = ledgerInvoicesRef(ticked.map((c) => c.billId ?? ""), [...customers][0]);
  if (bank === selected) return { ...out, canMatch: true, reason: null, ref };
  if (ticked.length === 1 && bank < selected) return { ...out, canMatch: true, partPayment: true, reason: null, ref };
  return {
    ...out,
    reason: bank > selected ? "The payment is more than the invoices ticked. Tick the other invoices it pays." : "The invoices ticked are more than the payment. Untick one, so they add up to the bank amount.",
  };
}

/** Money out pays a bill; money in pays a customer invoice (#55). Never the other way round. */
export const fitsDirection = (txn: Pick<BankTransaction, "amount">, c: Pick<InvoiceCandidate, "kind">) => (c.kind === "invoice") === txn.amount > 0;

/** A bill or customer invoice that exists only in QuickBooks/Xero (no ScanTrix invoice to open). */
export const isLedgerBill = (id: string | null | undefined) => Boolean(id?.startsWith("ledger:") || id?.startsWith("ledgerinv:"));

export function toCandidates(...lists: InvoiceRecord[][]): InvoiceCandidate[] {
  const seen = new Set<string>();
  const out: InvoiceCandidate[] = [];
  for (const list of lists) {
    for (const inv of list) {
      if (!inv?._id || seen.has(inv._id)) continue;
      seen.add(inv._id);
      const d = inv.extractedData;
      out.push({
        id: inv._id,
        vendor: d?.vendorName || "Unknown vendor",
        number: d?.invoiceNumber || "",
        date: (d?.invoiceDate || inv.createdAt || "").slice(0, 10),
        total: typeof d?.totalAmount === "number" ? d.totalAmount : null,
        billId: inv.quickbooks?.billId || null,
        glAccountId: d?.glAccountId || null,
        taxCodeId: d?.taxCodeId || null,
      });
    }
  }
  return out;
}

function daysApart(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isNaN(ta) || Number.isNaN(tb) ? Number.POSITIVE_INFINITY : Math.abs(ta - tb) / DAY_MS;
}

// Words that say nothing about who the vendor is.
const FILLER = new Set([
  "the", "and", "of", "inc", "incorporated", "ltd", "limited", "llc", "llp", "plc", "co", "corp", "corporation",
  "company", "pvt", "private", "pty", "gmbh", "sa", "bv", "group", "holdings",
]);
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w && !FILLER.has(w));

/**
 * True when the bank line's text names the bill's vendor: the vendor's first
 * real word ("Uber" in "Uber Technologies Inc") is a word in the bank text,
 * or the whole name, without spaces, is in it ("HOMEDEPOT" for "Home Depot").
 * Bank text is often short or coded ("AMZN MKTP"), so false is common and
 * only means "can't tell", not "a different vendor".
 */
export function vendorAgrees(txn: Pick<BankTransaction, "description" | "payee" | "merchantName" | "suggestion">, c: Pick<InvoiceCandidate, "vendor">): boolean {
  const vendor = words(c.vendor);
  if (vendor.length === 0 || c.vendor === "Unknown vendor") return false;
  const compact = vendor.join("");
  // The vendor steps 2 and 3 found for this payee (a person linked it, or its clean name) counts too (24 Nov).
  const suggested = (txn.suggestion as { payee?: string } | null | undefined)?.payee;
  if (suggested && words(suggested).join("") === compact) return true;
  const bank = words(`${txn.merchantName ?? ""} ${txn.payee ?? ""} ${txn.description}`);
  if (bank.length === 0) return false;
  if (vendor[0].length >= 3 && bank.includes(vendor[0])) return true;
  // A shortened bank name that starts with the vendor's first word: "PETROCAN 0123" for Petro-Canada.
  if (vendor[0].length >= 4 && bank.some((b) => b.startsWith(vendor[0]))) return true;
  return compact.length >= 4 && bank.join("").includes(compact);
}

type MatchableLine = Pick<BankTransaction, "amount" | "date" | "description" | "payee" | "merchantName" | "suggestion">;

/**
 * Closest first: smallest amount difference (money in or out compared by size),
 * then a bill from the vendor the bank text names, then nearest date.
 */
export function rankInvoices(txn: MatchableLine, candidates: InvoiceCandidate[]): InvoiceCandidate[] {
  const size = Math.abs(txn.amount);
  const diff = (c: InvoiceCandidate) => (c.total === null ? Number.POSITIVE_INFINITY : Math.abs(Math.abs(c.total) - size));
  const named = new Map(candidates.map((c) => [c.id, vendorAgrees(txn, c) ? 0 : 1]));
  return [...candidates].sort(
    (a, b) => diff(a) - diff(b) || (named.get(a.id) ?? 1) - (named.get(b.id) ?? 1) || daysApart(a.date, txn.date) - daysApart(b.date, txn.date),
  );
}

/** The bills lines are matched to. Customer invoices are left out: several lines can pay one. */
const matchedBills = (txns: readonly BankTransaction[]) => txns.flatMap((t) => (t.status === "matched" && t.matchedInvoiceId && !t.matchedInvoiceId.startsWith("ledgerinv:") ? [t.matchedInvoiceId] : []));

/** True when the amounts agree to the cent. */
export function isExactAmount(txn: Pick<BankTransaction, "amount">, c: InvoiceCandidate): boolean {
  return c.total !== null && Math.round(Math.abs(c.total) * 100) === Math.round(Math.abs(txn.amount) * 100);
}

/** Strong = same amount to the cent, dated within 7 days of the bank line, AND the bank text names the bill's vendor. */
export function isStrongMatch(txn: MatchableLine, c: InvoiceCandidate): boolean {
  return isExactAmount(txn, c) && daysApart(c.date, txn.date) <= 7 && vendorAgrees(txn, c);
}

/**
 * Bills that can't be paid by a bank line any more: matched to a line already
 * (one line per bill, the server refuses a second), or with nothing left to
 * pay in QuickBooks/Xero (`paidBillIds`, the provider's own bill ids). A
 * customer invoice closes only when nothing is left of it (30 Dec).
 */
export function closedBills(txns: BankTransaction[], candidates: InvoiceCandidate[], paidBillIds: ReadonlySet<string>): Set<string> {
  const out = new Set(matchedBills(txns));
  for (const c of candidates) if (c.kind === "invoice" ? c.total !== null && c.total <= 0 : c.billId && paidBillIds.has(c.billId)) out.add(c.id);
  return out;
}

/** The bills a line may be matched to: open ones, plus the one it is matched to now. */
export function billsFor(txn: Pick<BankTransaction, "matchedInvoiceId">, candidates: InvoiceCandidate[], closed: ReadonlySet<string>): InvoiceCandidate[] {
  const own = new Set(txn.matchedInvoiceId ? matchParts(txn.matchedInvoiceId) : []);
  return candidates.filter((c) => own.has(c.id) || !closed.has(c.id));
}

/**
 * Worth showing without a search (#55, 21 Dec: a 2020 bill was offered for a
 * deposit): the same amount within 120 days, or within a quarter of the amount
 * and 90 days. A customer invoice paid in part is shown for a further payment
 * of up to what is left (30 Dec). Anything else is found by searching.
 */
export function isPlausible(txn: Pick<BankTransaction, "amount" | "date">, c: InvoiceCandidate): boolean {
  const days = daysApart(c.date, txn.date);
  if (isExactAmount(txn, c)) return days <= 120;
  const size = Math.abs(txn.amount);
  if (c.kind === "invoice" && isPartPaid(c) && cents(c.total) >= cents(size)) return days <= 120;
  return c.total !== null && Math.abs(Math.abs(c.total) - size) <= size * 0.25 && days <= 90;
}

/** The Match dialog's list: the right direction, plausible ones unless the person searches, closest first. */
export function dialogCandidates(txn: MatchableLine & Pick<BankTransaction, "matchedInvoiceId">, candidates: InvoiceCandidate[], closed: ReadonlySet<string>, search: string): InvoiceCandidate[] {
  const own = new Set(txn.matchedInvoiceId ? matchParts(txn.matchedInvoiceId) : []);
  const open = billsFor(txn, candidates, closed).filter((c) => own.has(c.id) || fitsDirection(txn, c));
  const q = search.trim().toLowerCase();
  const shown = q ? open.filter((c) => `${c.vendor} ${c.number}`.toLowerCase().includes(q)) : open.filter((c) => own.has(c.id) || isPlausible(txn, c));
  return rankInvoices(txn, shown);
}

/**
 * The GL account / Match box (Saurabh, 21 Dec, like QuickBooks' "Category or
 * match"): once a customer is picked on money in, that customer's open
 * invoices, closest first; none with nothing left to pay.
 */
export function customerInvoicesFor(
  txn: MatchableLine & Pick<BankTransaction, "id" | "customerId" | "matchedInvoiceId">,
  candidates: InvoiceCandidate[],
  closed: ReadonlySet<string>,
): InvoiceCandidate[] {
  if (txn.amount <= 0 || !txn.customerId) return [];
  // Every open invoice of the customer, whatever its date or amount (23 Dec), closest first.
  const mine = billsFor(txn, candidates, closed).filter((c) => c.kind === "invoice" && customerOf(c) === txn.customerId);
  return rankInvoices(txn, mine);
}

export interface StrongSuggestion {
  txn: BankTransaction;
  invoice: InvoiceCandidate;
}

/**
 * For each money-out line still to review, its best-ranked bill when that bill is a
 * strong match. A bill is offered to one line only, and never when it is
 * closed (see closedBills). When two open bills are both strong matches (the
 * same vendor billed the same amount twice), none is offered: a person picks
 * the bill in the Match dialog (Saurabh, 20 Nov).
 */
export function findStrongSuggestions(txns: BankTransaction[], candidates: InvoiceCandidate[], closed: ReadonlySet<string> = new Set()): StrongSuggestion[] {
  const taken = new Set(closed);
  for (const id of matchedBills(txns)) taken.add(id);
  const out: StrongSuggestion[] = [];
  for (const txn of txns) {
    // Money out pays a bill, money in a customer invoice (#55): the same rules either way.
    if (txn.status !== "review" || txn.amount === 0) continue;
    const [best, next] = rankInvoices(txn, candidates.filter((c) => !taken.has(c.id) && fitsDirection(txn, c)));
    if (best && isStrongMatch(txn, best) && !(next && isStrongMatch(txn, next))) {
      taken.add(best.id);
      out.push({ txn, invoice: best });
    }
  }
  return out;
}

/**
 * What the button on a suggested match does, in words (#3, 21 Dec: "Accept &
 * send" didn't say it pays the bill in QuickBooks).
 */
export function payWords(c: Pick<InvoiceCandidate, "number" | "vendor" | "kind">, providerName: string, sends: boolean): { label: string; title: string } {
  if (c.kind === "invoice") {
    const invoice = c.number ? `invoice #${c.number}` : `the ${c.vendor} invoice`;
    return sends
      ? { label: "Record payment", title: `Records this customer payment against ${invoice} in ${providerName}` }
      : { label: "Match", title: `Matches this line to ${invoice}; the payment is recorded in ${providerName} when you send it from Matched` };
  }
  const bill = c.number ? `bill #${c.number}` : `the ${c.vendor} bill`;
  return sends
    ? { label: "Pay bill", title: `Records this payment against ${bill} in ${providerName}` }
    : { label: "Match", title: `Matches this line to ${bill}; it is paid in ${providerName} when you send it from Matched` };
}

/** Link into the paperwork-request wizard, pre-filled from a money-out bank line. */
export function paperworkHref(txn: Pick<BankTransaction, "description" | "amount" | "date">): string {
  const params = new URLSearchParams({
    new: "1",
    item: txn.description,
    amount: String(Math.round(Math.abs(txn.amount) * 100) / 100),
    date: txn.date,
  });
  return `/requests?${params.toString()}`;
}
