// SERVER-ONLY. Posting bank lines into the company's accounting software.
//
// The QuickBooks/Xero sign-in lives in the Savetrix backend; this server never
// holds a refresh token. It asks the backend for a working access token per
// batch (token.ts) and talks to QuickBooks or Xero directly with it.

export type LedgerProvider = "quickbooks" | "xero";

export interface LedgerContext {
  provider: LedgerProvider;
  /** QuickBooks realmId, or Xero tenant id. */
  tenantId: string;
  accessToken: string;
  /** QuickBooks only: "sandbox" or "production" API host. */
  environment: string;
  /** Xero only: lets a link open the right organisation. */
  shortCode: string | null;
}

/** One account in the chart of accounts, in the provider's own ids. */
export interface LedgerAccount {
  id: string;
  name: string;
  /**
   * bank / card: money is paid from or into it. income / expense: a line's
   * category. payable / receivable: Accounts Payable / Receivable, which a
   * bank line reaches only through a bill payment (or a customer payment).
   */
  kind: "bank" | "card" | "income" | "expense" | "payable" | "receivable" | "other";
  type: string;
  currency: string | null;
  /** QuickBooks sub-accounts: the parent account's id. */
  parentId?: string | null;
  /** QuickBooks AccountSubType ("GlobalTaxPayable"), Xero SystemAccount ("GST"): tells tax accounts apart. */
  subtype?: string | null;
  /** The account's own description, when the company wrote one (step 4 reads it). */
  description?: string | null;
}

/** What the company itself says about where it is (tax rules depend on it). */
export interface LedgerCompanyInfo {
  /** "US", "CA", "GB"… */
  country: string | null;
  homeCurrency: string | null;
}

interface PostingBase {
  /** "YYYY-MM-DD". */
  date: string;
  /** Always positive; the kind says which way the money went. */
  amount: number;
  memo: string;
  /**
   * The bank account's currency, when known. QuickBooks is told it on the entry:
   * left out, it took a USD line as the home currency and refused it with "You
   * can use one foreign currency per transaction" (Saurabh, 21 Dec).
   */
  currency?: string | null;
  /** Home currency units for one unit of `currency`, on the entry's date. Only on an entry in a foreign currency (30 Dec). */
  exchangeRate?: number;
}

/**
 * What one bank line becomes. bankAccount is the mapped bank or credit-card
 * account in QuickBooks/Xero; ids are the provider's own.
 */
export type Posting =
  | (PostingBase & { kind: "expense"; bankAccount: { id: string; isCard: boolean }; vendorId: string | null; glAccountId: string; taxCodeId: string | null; taxRate: number | null; customerId?: string | null })
  | (PostingBase & { kind: "deposit"; bankAccount: { id: string; isCard: boolean }; vendorId: string | null; glAccountId: string; taxCodeId: string | null; taxRate: number | null; customerId?: string | null })
  | (PostingBase & { kind: "billPayment"; bankAccount: { id: string; isCard: boolean }; vendorId: string; billId: string })
  | (PostingBase & { kind: "transfer"; fromAccountId: string; toAccountId: string })
  /** Money in paying a customer's invoice (#55, 21 Dec): a QuickBooks Payment, a Xero payment on the sales invoice. */
  | (PostingBase & { kind: "customerPayment"; bankAccount: { id: string; isCard: boolean }; customerId: string; invoices: { invoiceId: string; amount: number }[] });

export interface PostedEntry {
  externalId: string;
  url: string | null;
}

/** A raw HTTP request to the provider, built by a pure function (tested on its own). */
export interface LedgerRequest {
  method: "GET" | "POST" | "PUT";
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
}

/**
 * definite: the provider refused the request, so nothing was created and a
 *   retry may use a fresh idempotency key (after the user fixes the cause).
 * unknown: no clear answer (network, 5xx, timeout). The entry MAY exist, so a
 *   retry must reuse the same key: the provider then answers with the original.
 */
export class LedgerError extends Error {
  constructor(
    message: string,
    readonly outcome: "definite" | "unknown",
    readonly code: "reconnect" | "scope" | "permission" | "not_configured" | "validation" | "rate_limit" | "unavailable" = "validation",
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

/**
 * An entry already in the books that moved money in or out of a bank or card
 * account: an expense, deposit, transfer side, bill or customer payment. Read
 * to find bank lines someone entered straight into QuickBooks/Xero.
 */
export interface LedgerEntry {
  /** Unique per entry side: `${entity}:${id}`, plus ":from"/":to" for a transfer. */
  key: string;
  /** The provider's own type: "Purchase", "Deposit", "BankTransaction", "Payment"... */
  entity: string;
  /** The provider's id (the same for both sides of a transfer). */
  id: string;
  /** The bank or card account in QuickBooks/Xero the money moved in. */
  accountId: string;
  /** "YYYY-MM-DD". */
  date: string;
  /** Cents; negative = money out of that account. */
  amountCents: number;
  /** For people: "Expense", "Deposit", "Transfer", "Bill payment"... */
  label: string;
  /** Who was paid or who paid, or the memo. */
  name: string | null;
  url: string | null;
}

/**
 * One coded line of an entry already in the books, for learning how the company
 * codes (Smart Suggestions, history): a bill or expense line with its vendor,
 * account and tax code, a deposit line, or a bill payment.
 */
export interface HistoryLine {
  entity: "Bill" | "Purchase" | "Deposit" | "BillPayment" | "CreditCardPayment";
  /** The provider's id of the entry. */
  id: string;
  /** The line's position in the entry (0 for an entry with one line). */
  line: number;
  /** "YYYY-MM-DD". */
  date: string;
  /** The line's amount in cents, positive. */
  amountCents: number;
  /** Who was paid or who paid: the provider's vendor (or customer) id and name. */
  vendorId: string | null;
  vendorName: string | null;
  /** The GL account the line was coded to (null for a bill payment). */
  accountId: string | null;
  taxCodeId: string | null;
  /** The bank or card account the money moved in (expenses, deposits, bill payments). */
  bankAccountId: string | null;
  /** Money back onto a card (a refund) rather than money out. */
  credit: boolean;
  /** The line's own words (its description, else the entry's memo), for finding similar items. */
  description: string | null;
  /** The biggest line of its entry: the one that speaks for the entry when counting. */
  dominant: boolean;
}

export interface LedgerAdapter {
  listAccounts(ctx: LedgerContext): Promise<LedgerAccount[]>;
  companyInfo?(ctx: LedgerContext): Promise<LedgerCompanyInfo>;
  /**
   * The company's own rate for a foreign currency on a day (home units for one
   * unit), or null when it has none. Absent where the provider fills it in
   * itself: Xero uses its day rate when none is sent.
   */
  exchangeRate?(ctx: LedgerContext, currency: string, date: string): Promise<number | null>;
  /** Entries dated from..to ("YYYY-MM-DD", inclusive) that moved money in a bank or card account. */
  entriesBetween(ctx: LedgerContext, from: string, to: string): Promise<LedgerEntry[]>;
  /** The coded lines of bills, expenses, deposits and bill payments dated from..to. Absent where the provider's terms don't allow it. */
  historyBetween?(ctx: LedgerContext, from: string, to: string): Promise<HistoryLine[]>;
  /** Of these bills (the provider's own ids), the ones with nothing left to pay. Unknown ids are left out. */
  paidBills(ctx: LedgerContext, billIds: string[]): Promise<string[]>;
  post(ctx: LedgerContext, posting: Posting, idempotencyKey: string): Promise<PostedEntry>;
  /** Bills with something left to pay, dated in the last year: entered in QuickBooks/Xero by hand too, not only through ScanTrix. */
  openBills?(ctx: LedgerContext): Promise<OpenBill[]>;
  /** Customer invoices with something left to pay, dated in the last year (money in, #55). */
  openInvoices?(ctx: LedgerContext): Promise<OpenInvoice[]>;
  /** The company's active customers, for the Payee box on money in (#56). */
  customers?(ctx: LedgerContext): Promise<LedgerCustomer[]>;
  /** Adds a customer and returns it (#56: "add a new customer the same way we add a vendor"). */
  createCustomer?(ctx: LedgerContext, name: string): Promise<LedgerCustomer>;
}

export interface LedgerCustomer {
  id: string;
  name: string;
  currency: string | null;
}

/** A customer invoice in QuickBooks/Xero with money still owed on it (a match candidate for money in). */
export interface OpenInvoice {
  invoiceId: string;
  customerId: string;
  customerName: string;
  number: string;
  date: string;
  /** What is left to pay. */
  balance: number;
  /** The whole invoice, to show "2,000.00 left of 4,520.00" once part of it is paid. */
  total?: number | null;
  currency: string | null;
}

/**
 * A match to customer invoices is saved as "ledgerinv:<invoiceId>[,<invoiceId>…]:<customerId>":
 * one payment from one customer, linked to every invoice in it (Saurabh, 23 Dec).
 */
export const MAX_MATCH_INVOICES = 25;
export const ledgerInvoiceRef = (i: Pick<OpenInvoice, "invoiceId" | "customerId">) => `ledgerinv:${i.invoiceId}:${i.customerId}`;
export const ledgerInvoicesRef = (invoiceIds: readonly string[], customerId: string) => `ledgerinv:${invoiceIds.join(",")}:${customerId}`;
export function parseLedgerInvoiceRef(ref: string | null | undefined): { invoiceId: string; invoiceIds: string[]; customerId: string } | null {
  const m = /^ledgerinv:([^:]{1,1100}):([^:,]{1,40})$/.exec(ref ?? "");
  if (!m) return null;
  const invoiceIds = m[1].split(",");
  if (invoiceIds.length > MAX_MATCH_INVOICES || invoiceIds.some((id) => !id || id.length > 40) || new Set(invoiceIds).size !== invoiceIds.length) return null;
  return { invoiceId: invoiceIds[0], invoiceIds, customerId: m[2] };
}
/** The one-invoice refs a match covers, which "already matched" checks compare. Any other ref is itself. */
export function matchParts(ref: string): string[] {
  const inv = parseLedgerInvoiceRef(ref);
  return inv ? inv.invoiceIds.map((invoiceId) => ledgerInvoiceRef({ invoiceId, customerId: inv.customerId })) : [ref];
}

/**
 * What other bank lines will take from each customer invoice once they are sent
 * (cents per invoice id): a line on one invoice takes its own amount, a line on
 * several pays each of them in full. One invoice can have several payments (30 Dec).
 */
export function invoiceClaims(lines: readonly { ref: string | null | undefined; cents: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const inv = parseLedgerInvoiceRef(l.ref);
    if (!inv) continue;
    for (const id of inv.invoiceIds) out.set(id, (out.get(id) ?? 0) + (inv.invoiceIds.length > 1 ? Number.POSITIVE_INFINITY : Math.abs(l.cents)));
  }
  return out;
}

/** A bill in QuickBooks/Xero with money still owed on it (a match candidate). */
export interface OpenBill {
  billId: string;
  vendorId: string;
  vendorName: string;
  number: string;
  date: string;
  /** What is left to pay. */
  balance: number;
  currency: string | null;
}

/** A match to a bill that exists only in QuickBooks/Xero is saved as "ledger:<billId>:<vendorId>". */
export const ledgerBillRef = (b: Pick<OpenBill, "billId" | "vendorId">) => `ledger:${b.billId}:${b.vendorId}`;
export function parseLedgerBillRef(ref: string): { billId: string; vendorId: string } | null {
  const m = /^ledger:([^:]{1,40}):([^:]{1,40})$/.exec(ref);
  return m ? { billId: m[1], vendorId: m[2] } : null;
}
