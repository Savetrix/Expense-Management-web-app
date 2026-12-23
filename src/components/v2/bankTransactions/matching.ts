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
export function withLedgerInvoices(candidates: InvoiceCandidate[], invoices: readonly { invoiceId: string; customerId: string; customerName: string; number: string; date: string; balance: number }[]): InvoiceCandidate[] {
  return [
    ...candidates,
    ...invoices.map((i) => ({ id: `ledgerinv:${i.invoiceId}:${i.customerId}`, kind: "invoice" as const, vendor: i.customerName || "Unknown customer", number: i.number, date: i.date, total: i.balance, billId: i.invoiceId, glAccountId: null, taxCodeId: null })),
  ];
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
 * pay in QuickBooks/Xero (`paidBillIds`, the provider's own bill ids).
 */
export function closedBills(txns: BankTransaction[], candidates: InvoiceCandidate[], paidBillIds: ReadonlySet<string>): Set<string> {
  const out = new Set(txns.filter((t) => t.status === "matched" && t.matchedInvoiceId).map((t) => t.matchedInvoiceId as string));
  for (const c of candidates) if (c.billId && paidBillIds.has(c.billId)) out.add(c.id);
  return out;
}

/** The bills a line may be matched to: open ones, plus the one it is matched to now. */
export function billsFor(txn: Pick<BankTransaction, "matchedInvoiceId">, candidates: InvoiceCandidate[], closed: ReadonlySet<string>): InvoiceCandidate[] {
  return candidates.filter((c) => c.id === txn.matchedInvoiceId || !closed.has(c.id));
}

/**
 * Worth showing without a search (#55, 21 Dec: a 2020 bill was offered for a
 * deposit): the same amount within 120 days, or within a quarter of the amount
 * and 90 days. Anything else is found by searching.
 */
export function isPlausible(txn: Pick<BankTransaction, "amount" | "date">, c: InvoiceCandidate): boolean {
  const days = daysApart(c.date, txn.date);
  if (isExactAmount(txn, c)) return days <= 120;
  const size = Math.abs(txn.amount);
  return c.total !== null && Math.abs(Math.abs(c.total) - size) <= size * 0.25 && days <= 90;
}

/** The Match dialog's list: the right direction, plausible ones unless the person searches, closest first. */
export function dialogCandidates(txn: MatchableLine & Pick<BankTransaction, "matchedInvoiceId">, candidates: InvoiceCandidate[], closed: ReadonlySet<string>, search: string): InvoiceCandidate[] {
  const open = billsFor(txn, candidates, closed).filter((c) => c.id === txn.matchedInvoiceId || fitsDirection(txn, c));
  const q = search.trim().toLowerCase();
  const shown = q ? open.filter((c) => `${c.vendor} ${c.number}`.toLowerCase().includes(q)) : open.filter((c) => c.id === txn.matchedInvoiceId || isPlausible(txn, c));
  return rankInvoices(txn, shown);
}

/**
 * The GL account / Match box (Saurabh, 21 Dec, like QuickBooks' "Category or
 * match"): once a customer is picked on money in, that customer's open
 * invoices, closest first; none already matched to another line.
 */
export function customerInvoicesFor(
  txn: MatchableLine & Pick<BankTransaction, "id" | "customerId" | "matchedInvoiceId">,
  candidates: InvoiceCandidate[],
  closed: ReadonlySet<string>,
  lines: readonly Pick<BankTransaction, "id" | "status" | "matchedInvoiceId">[],
): InvoiceCandidate[] {
  if (txn.amount <= 0 || !txn.customerId) return [];
  const taken = new Set(lines.filter((l) => l.id !== txn.id && l.status === "matched" && l.matchedInvoiceId).map((l) => l.matchedInvoiceId as string));
  const mine = billsFor(txn, candidates, closed).filter((c) => c.kind === "invoice" && c.id.split(":")[2] === txn.customerId && !taken.has(c.id));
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
  for (const t of txns) if (t.status === "matched" && t.matchedInvoiceId) taken.add(t.matchedInvoiceId);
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
