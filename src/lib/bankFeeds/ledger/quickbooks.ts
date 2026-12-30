// SERVER-ONLY. Bank lines → QuickBooks Online entries:
//   money out          → Purchase (an "Expense"; on a card account, a card charge)
//   money in, bank     → Deposit
//   money in, card     → Purchase with Credit: true (a card refund)
//   matched to a bill  → BillPayment against the bill already in QuickBooks
//   transfer           → Transfer
// Every write carries requestid: QuickBooks answers a repeated requestid with
// the original response instead of creating a second entry.
import { ledgerFetch, round2 } from "./http";
import { LedgerError, type LedgerCustomer, type OpenBill, type OpenInvoice, type HistoryLine, type LedgerAccount, type LedgerAdapter, type LedgerContext, type LedgerEntry, type LedgerRequest, type PostedEntry, type Posting } from "./types";

const API = { sandbox: "https://sandbox-quickbooks.api.intuit.com", production: "https://quickbooks.api.intuit.com" };
const APP = { sandbox: "https://app.sandbox.qbo.intuit.com/app", production: "https://app.qbo.intuit.com/app" };
const MINOR_VERSION = "75";

const envOf = (ctx: LedgerContext) => (ctx.environment === "production" ? "production" : "sandbox");
/** QBO_API_BASE replaces the host in tests against a stand-in; never set in production. */
const apiBase = (ctx: LedgerContext) => process.env.QBO_API_BASE?.trim() || API[envOf(ctx)];

/** Amount and tax for one line from the bank's gross amount. */
function lineAmounts(gross: number, taxCodeId: string | null, taxRate: number | null) {
  if (!taxCodeId) return { amount: round2(gross), tax: null };
  const rate = taxRate && taxRate > 0 ? taxRate : 0;
  // Bank amounts include tax. QuickBooks wants the net Amount plus the
  // tax-inclusive total when GlobalTaxCalculation is TaxInclusive.
  return { amount: round2(gross / (1 + rate / 100)), tax: { TaxCodeRef: { value: taxCodeId }, TaxInclusiveAmt: round2(gross) } };
}

/** One rate inside a tax code ("HST (ITC) ON" 13%; GST/PST has two). */
export interface TaxComponent {
  rateId: string;
  percent: number;
}

/**
 * The tax lines for a tax-inclusive bank amount, so QuickBooks keeps the
 * bank's exact total. Without them QuickBooks works the tax out again from the
 * rounded net and can land a cent away: 85.40 with HST 13% became 85.41
 * (net 75.58 + 9.83) on the sandbox, 21 Nov. Here tax = gross − net (9.82),
 * split over the code's rates, the last rate taking the rounding. Null when
 * there is nothing to fix (no rates, or a zero rate).
 */
export function taxDetail(gross: number, net: number, components: readonly TaxComponent[] | null | undefined) {
  const parts = (components ?? []).filter((c) => c.percent > 0);
  if (parts.length === 0) return null;
  const totalTax = round2(gross - net);
  let left = totalTax;
  const lines = parts.map((c, i) => {
    const amount = i === parts.length - 1 ? round2(left) : round2((net * c.percent) / 100);
    left = round2(left - amount);
    return { Amount: amount, DetailType: "TaxLineDetail", TaxLineDetail: { TaxRateRef: { value: c.rateId }, PercentBased: true, TaxPercent: c.percent, NetAmountTaxable: net } };
  });
  return { TotalTax: totalTax, TaxLine: lines };
}

/**
 * The entry's currency (types.ts PostingBase.currency), when known, with its
 * rate when it is foreign: QuickBooks refuses a foreign entry without one
 * (30 Dec). A Transfer takes neither field; QuickBooks uses its own rate there.
 */
const currencyRef = (posting: Posting) => (posting.currency ? { CurrencyRef: { value: posting.currency.toUpperCase() }, ...(posting.exchangeRate ? { ExchangeRate: posting.exchangeRate } : {}) } : {});

/** Pure: the HTTP request for one posting. `taxRates`: the rates inside the line's tax code, when known (taxDetail). */
export function buildQbRequest(posting: Posting, idempotencyKey: string, taxRates?: readonly TaxComponent[] | null): { entity: string; request: LedgerRequest } {
  const query = { requestid: idempotencyKey.slice(0, 50) };
  const note = posting.memo.slice(0, 4000);
  switch (posting.kind) {
    case "expense":
    case "deposit": {
      const { amount, tax } = lineAmounts(posting.amount, posting.taxCodeId, posting.taxRate);
      // The rates must add up to the code's rate the amounts were split with, or the tax lines would be wrong.
      // Always the code's PURCHASE rates: QuickBooks itself taxes a bank Deposit line on the purchase
      // side (TaxApplicableOn "Purchase") and refused the sales rate there (sandbox, 21 Nov).
      const sum = (taxRates ?? []).reduce((s, c) => s + c.percent, 0);
      const detail = tax && posting.taxRate && Math.abs(sum - posting.taxRate) < 0.001 ? taxDetail(posting.amount, amount, taxRates) : null;
      const taxMode = tax ? { GlobalTaxCalculation: "TaxInclusive", ...(detail ? { TxnTaxDetail: detail } : {}) } : {};
      const refund = posting.kind === "deposit" && posting.bankAccount.isCard;
      if (posting.kind === "expense" || refund) {
        return {
          entity: "Purchase",
          request: {
            method: "POST",
            path: "/purchase",
            query,
            body: {
              PaymentType: posting.bankAccount.isCard ? "CreditCard" : "Cash",
              AccountRef: { value: posting.bankAccount.id },
              ...currencyRef(posting),
              ...(refund && { Credit: true }),
              ...(posting.vendorId ? { EntityRef: { value: posting.vendorId, type: "Vendor" } } : posting.customerId ? { EntityRef: { value: posting.customerId, type: "Customer" } } : {}),
              TxnDate: posting.date,
              PrivateNote: note,
              ...taxMode,
              Line: [
                {
                  DetailType: "AccountBasedExpenseLineDetail",
                  Amount: amount,
                  Description: note.slice(0, 4000),
                  AccountBasedExpenseLineDetail: { AccountRef: { value: posting.glAccountId }, ...(tax ?? {}) },
                },
              ],
            },
          },
        };
      }
      return {
        entity: "Deposit",
        request: {
          method: "POST",
          path: "/deposit",
          query,
          body: {
            DepositToAccountRef: { value: posting.bankAccount.id },
            ...currencyRef(posting),
            TxnDate: posting.date,
            PrivateNote: note,
            ...taxMode,
            Line: [
              {
                DetailType: "DepositLineDetail",
                Amount: amount,
                Description: note.slice(0, 4000),
                DepositLineDetail: {
                  AccountRef: { value: posting.glAccountId },
                  // The payer: a customer when one was picked (#56), else the vendor as before.
                  ...(posting.customerId ? { Entity: { value: posting.customerId, type: "Customer" } } : posting.vendorId ? { Entity: { value: posting.vendorId, type: "Vendor" } } : {}),
                  ...(tax ? { TaxCodeRef: tax.TaxCodeRef } : {}),
                },
              },
            ],
          },
        },
      };
    }
    case "billPayment": {
      const amount = round2(posting.amount);
      return {
        entity: "BillPayment",
        request: {
          method: "POST",
          path: "/billpayment",
          query,
          body: {
            VendorRef: { value: posting.vendorId },
            ...currencyRef(posting),
            TotalAmt: amount,
            TxnDate: posting.date,
            PrivateNote: note,
            ...(posting.bankAccount.isCard
              ? { PayType: "CreditCard", CreditCardPayment: { CCAccountRef: { value: posting.bankAccount.id } } }
              : { PayType: "Check", CheckPayment: { BankAccountRef: { value: posting.bankAccount.id } } }),
            Line: [{ Amount: amount, LinkedTxn: [{ TxnId: posting.billId, TxnType: "Bill" }] }],
          },
        },
      };
    }
    case "customerPayment": {
      const amount = round2(posting.amount);
      return {
        entity: "Payment",
        request: {
          method: "POST",
          path: "/payment",
          query,
          body: {
            CustomerRef: { value: posting.customerId },
            ...currencyRef(posting),
            TotalAmt: amount,
            TxnDate: posting.date,
            PrivateNote: note,
            DepositToAccountRef: { value: posting.bankAccount.id },
            // One payment, one line per invoice it pays (several invoices of one customer, 23 Dec).
            Line: posting.invoices.map((i) => ({ Amount: round2(i.amount), LinkedTxn: [{ TxnId: i.invoiceId, TxnType: "Invoice" }] })),
          },
        },
      };
    }
    case "transfer":
      return {
        entity: "Transfer",
        request: {
          method: "POST",
          path: "/transfer",
          query,
          body: { FromAccountRef: { value: posting.fromAccountId }, ToAccountRef: { value: posting.toAccountId }, Amount: round2(posting.amount), TxnDate: posting.date, PrivateNote: note },
        },
      };
  }
}

const APP_PATH: Record<string, string> = { Purchase: "expense", Deposit: "deposit", BillPayment: "billpayment", Transfer: "transfer", Payment: "recvpayment" };

/**
 * QuickBooks' own words for a refusal. Its Message is often the generic "A
 * business validation error has occurred while processing your request", with
 * the real reason in Detail: the reason goes first, so a short view still shows it (21 Dec).
 */
export function qbFaultText(data: unknown): string {
  const fault = (data as { Fault?: { Error?: { Message?: string; Detail?: string; code?: string }[] } } | null)?.Fault?.Error?.[0];
  if (!fault) return "";
  const message = (fault.Message ?? "").trim();
  const detail = (fault.Detail ?? "").replace(/^Business Validation Error:\s*/i, "").trim();
  if (!detail) return message;
  if (!message || /business validation error has occurred/i.test(message) || detail.includes(message)) return detail;
  return `${detail} (${message})`;
}

export function qbError(status: number, data: unknown): LedgerError {
  const detail = qbFaultText(data);
  if (status === 401) return new LedgerError("QuickBooks didn't accept the sign-in. Try again; if it keeps failing, reconnect QuickBooks.", "definite", "reconnect");
  if (status === 403) return new LedgerError(detail || "QuickBooks refused this for this company.", "definite", "permission");
  if (status === 429) return new LedgerError("QuickBooks is busy. Try again in a minute.", "definite", "rate_limit");
  if (status >= 500) return new LedgerError(detail || `QuickBooks had a problem (${status}). Try again.`, "unknown", "unavailable");
  return new LedgerError(detail || `QuickBooks refused the entry (${status}).`, "definite", "validation");
}

async function call(ctx: LedgerContext, req: LedgerRequest) {
  const params = new URLSearchParams({ minorversion: MINOR_VERSION, ...(req.query ?? {}) });
  const url = `${apiBase(ctx)}/v3/company/${encodeURIComponent(ctx.tenantId)}${req.path}?${params}`;
  const res = await ledgerFetch(url, {
    method: req.method,
    headers: { Authorization: `Bearer ${ctx.accessToken}`, Accept: "application/json", ...(req.body ? { "Content-Type": "application/json" } : {}) },
    ...(req.body ? { body: JSON.stringify(req.body) } : {}),
  });
  if (res.status < 200 || res.status >= 300) throw qbError(res.status, res.data);
  return res.data as Record<string, unknown>;
}

function kindOf(type: string): LedgerAccount["kind"] {
  if (type === "Bank") return "bank";
  if (type === "Credit Card") return "card";
  if (type === "Accounts Payable") return "payable";
  if (type === "Accounts Receivable") return "receivable";
  if (type === "Income" || type === "Other Income") return "income";
  if (type === "Expense" || type === "Other Expense" || type === "Cost of Goods Sold") return "expense";
  return "other";
}

const QB_ID = /^\d{1,20}$/;
const BILL_CHUNK = 100;

/** Pure: the queries that read these bills' open balances, 100 bills each. Ids that aren't QuickBooks ids are dropped. */
export function buildQbBillBalanceQueries(billIds: string[]): LedgerRequest[] {
  const ids = Array.from(new Set(billIds.filter((id) => QB_ID.test(id))));
  const out: LedgerRequest[] = [];
  for (let i = 0; i < ids.length; i += BILL_CHUNK) {
    const list = ids.slice(i, i + BILL_CHUNK).map((id) => `'${id}'`).join(",");
    out.push({ method: "GET", path: "/query", query: { query: `select Id, Balance from Bill where Id in (${list}) MAXRESULTS 1000` } });
  }
  return out;
}

/** Pure: the bills in a query answer with a zero balance. */
export function paidFromQbAnswer(data: Record<string, unknown>): string[] {
  const rows = ((data.QueryResponse as { Bill?: { Id?: string; Balance?: number | string }[] } | undefined)?.Bill ?? []);
  return rows.filter((b) => b.Id && b.Balance !== undefined && b.Balance !== "" && Number(b.Balance) <= 0).map((b) => String(b.Id));
}

// ------------------------------------------------- entries already in the books

/** The QuickBooks entries that move money in a bank or card account. */
export const QB_ENTRY_ENTITIES = ["Purchase", "Deposit", "Transfer", "BillPayment", "Payment", "CreditCardPayment"] as const;
/** The entries a company's coding is learned from (Smart Suggestions, history). */
export const QB_HISTORY_ENTITIES = ["Bill", "Purchase", "Deposit", "BillPayment", "CreditCardPayment"] as const;
type QbEntity = (typeof QB_ENTRY_ENTITIES)[number] | (typeof QB_HISTORY_ENTITIES)[number] | "CreditCardPaymentTxn";
/**
 * What QuickBooks calls an entity in a query, in the order to try. Paying a
 * card from the bank is the CreditCardPayment entity, whose query name is
 * CreditCardPaymentTxn (older minor versions may answer to either).
 */
const QUERY_NAMES: Partial<Record<QbEntity, QbEntity[]>> = { CreditCardPayment: ["CreditCardPaymentTxn", "CreditCardPayment"] };
/** The rows of one entity in a query answer, under whichever name QuickBooks used. */
function rowsOf(data: Record<string, unknown>, entity: string): unknown[] {
  const answer = data.QueryResponse as Record<string, unknown[]> | undefined;
  return answer?.[entity] ?? (entity === "CreditCardPayment" ? answer?.CreditCardPaymentTxn : undefined) ?? [];
}
/** Newer entities some companies' API versions refuse; a refusal skips them instead of failing the read. */
const OPTIONAL_ENTITIES = new Set<string>(["CreditCardPayment"]);
const ENTRY_PAGE = 1000;
const ENTRY_MAX_PAGES = 10;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Pure: one page of one entity's entries dated from..to (inclusive). */
export function buildQbEntryQuery(entity: QbEntity, from: string, to: string, start = 1): LedgerRequest {
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) throw new Error("Dates must be YYYY-MM-DD.");
  return { method: "GET", path: "/query", query: { query: `select * from ${entity} where TxnDate >= '${from}' and TxnDate <= '${to}' STARTPOSITION ${start} MAXRESULTS ${ENTRY_PAGE}` } };
}

/** Pure: one page of bills dated since `since` (Balance is checked on the answer, so no unsupported filter is sent). */
export function buildQbOpenBillsQuery(since: string, start = 1): LedgerRequest {
  if (!ISO_DATE.test(since)) throw new Error("Dates must be YYYY-MM-DD.");
  return { method: "GET", path: "/query", query: { query: `select * from Bill where TxnDate >= '${since}' STARTPOSITION ${start} MAXRESULTS ${ENTRY_PAGE}` } };
}

/**
 * Pure: one page of invoices with money still owed, whatever their date (a customer's
 * old open invoice is shown too, 23 Dec). With `since`, the older date-limited read.
 */
export function buildQbOpenInvoicesQuery(since: string | null, start = 1): LedgerRequest {
  if (since !== null && !ISO_DATE.test(since)) throw new Error("Dates must be YYYY-MM-DD.");
  const where = since === null ? "Balance > '0'" : `TxnDate >= '${since}'`;
  return { method: "GET", path: "/query", query: { query: `select * from Invoice where ${where} STARTPOSITION ${start} MAXRESULTS ${ENTRY_PAGE}` } };
}

/** Pure: the customer invoices in a query answer with something left to pay. */
export function openInvoicesFromQbAnswer(data: Record<string, unknown>): OpenInvoice[] {
  return (rowsOf(data, "Invoice") as { Id?: string | number; CustomerRef?: { value?: string | number; name?: string }; DocNumber?: string; TxnDate?: string; Balance?: number; TotalAmt?: number; CurrencyRef?: { value?: string } }[])
    .filter((i) => i.Id != null && i.CustomerRef?.value != null && typeof i.Balance === "number" && i.Balance > 0)
    .map((i) => ({
      invoiceId: String(i.Id),
      customerId: String(i.CustomerRef?.value),
      customerName: i.CustomerRef?.name ?? "",
      number: i.DocNumber ?? "",
      date: i.TxnDate ?? "",
      balance: i.Balance as number,
      total: i.TotalAmt ?? null,
      currency: i.CurrencyRef?.value ?? null,
    }));
}

/** Pure: one page of active customers. All fields: the field list sent before 23 Dec never ran against a connected company, and his list came back empty. */
export function buildQbCustomersQuery(start = 1): LedgerRequest {
  return { method: "GET", path: "/query", query: { query: `select * from Customer where Active = true STARTPOSITION ${start} MAXRESULTS ${ENTRY_PAGE}` } };
}

/** Pure: the active customers in a query answer. */
export function customersFromQbAnswer(data: Record<string, unknown>): LedgerCustomer[] {
  return (rowsOf(data, "Customer") as { Id?: string | number; DisplayName?: string; CurrencyRef?: { value?: string } }[])
    .filter((c) => c.Id != null && c.DisplayName)
    .map((c) => ({ id: String(c.Id), name: c.DisplayName as string, currency: c.CurrencyRef?.value ?? null }));
}

/** Pure: the bills in a query answer with something left to pay. */
export function openBillsFromQbAnswer(data: Record<string, unknown>): OpenBill[] {
  return (rowsOf(data, "Bill") as { Id?: string | number; VendorRef?: { value?: string | number; name?: string }; DocNumber?: string; TxnDate?: string; Balance?: number; CurrencyRef?: { value?: string } }[])
    .filter((b) => b.Id != null && b.VendorRef?.value != null && typeof b.Balance === "number" && b.Balance > 0)
    .map((b) => ({
      billId: String(b.Id),
      vendorId: String(b.VendorRef?.value),
      vendorName: b.VendorRef?.name ?? "",
      number: b.DocNumber ?? "",
      date: b.TxnDate ?? "",
      balance: b.Balance as number,
      currency: b.CurrencyRef?.value ?? null,
    }));
}

type QbRef = { value?: string | number; name?: string };
interface QbEntryRow {
  Id?: string | number;
  TxnDate?: string;
  TotalAmt?: number | string;
  Amount?: number | string;
  PrivateNote?: string;
  // Purchase
  AccountRef?: QbRef;
  Credit?: boolean;
  PaymentType?: string;
  EntityRef?: QbRef;
  // Deposit, Payment
  DepositToAccountRef?: QbRef;
  Line?: { DepositLineDetail?: { Entity?: QbRef } }[];
  CustomerRef?: QbRef;
  // Transfer
  FromAccountRef?: QbRef;
  ToAccountRef?: QbRef;
  // BillPayment, Bill
  VendorRef?: QbRef;
  CheckPayment?: { BankAccountRef?: QbRef };
  CreditCardPayment?: { CCAccountRef?: QbRef };
  // CreditCardPayment (paying the card from the bank)
  BankAccountRef?: QbRef;
  CreditCardAccountRef?: QbRef;
}

const toCents = (n: unknown): number | null => {
  if ((typeof n !== "number" && typeof n !== "string") || n === "") return null;
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) : null;
};

/** Pure: the entries in one query answer, each as the money it moved in one bank or card account. */
export function entriesFromQbAnswer(entity: string, data: Record<string, unknown>, appBase: string): LedgerEntry[] {
  const rows = rowsOf(data, entity) as QbEntryRow[];
  const out: LedgerEntry[] = [];
  for (const r of rows) {
    const id = r.Id === undefined || r.Id === null ? "" : String(r.Id);
    const date = typeof r.TxnDate === "string" ? r.TxnDate.slice(0, 10) : "";
    if (!id || !ISO_DATE.test(date)) continue;
    const add = (account: QbRef | undefined, cents: number | null, label: string, name: string | null | undefined, path: string, side?: "from" | "to") => {
      if (!account?.value || !cents) return;
      out.push({
        key: `${entity}:${id}${side ? `:${side}` : ""}`,
        entity,
        id,
        accountId: String(account.value),
        date,
        amountCents: cents,
        label,
        name: name?.trim() || null,
        url: `${appBase}/${path}?txnId=${encodeURIComponent(id)}`,
      });
    };
    const total = toCents(r.TotalAmt);
    switch (entity) {
      case "Purchase": {
        // Credit = money back onto a card (a refund); otherwise money out.
        const credit = r.Credit === true;
        const cheque = r.PaymentType === "Check";
        add(r.AccountRef, total === null ? null : credit ? total : -total, credit ? "Card credit" : cheque ? "Cheque" : "Expense", r.EntityRef?.name ?? r.PrivateNote, credit ? "creditcardcredit" : cheque ? "check" : "expense");
        break;
      }
      case "Deposit":
        add(r.DepositToAccountRef, total, "Deposit", r.Line?.find((l) => l.DepositLineDetail?.Entity?.name)?.DepositLineDetail?.Entity?.name ?? r.PrivateNote, "deposit");
        break;
      case "Payment":
        add(r.DepositToAccountRef, total, "Customer payment", r.CustomerRef?.name, "recvpayment");
        break;
      case "BillPayment":
        add(r.CheckPayment?.BankAccountRef ?? r.CreditCardPayment?.CCAccountRef, total === null ? null : -total, "Bill payment", r.VendorRef?.name, "billpayment");
        break;
      case "CreditCardPayment": {
        const amount = toCents(r.Amount);
        add(r.BankAccountRef, amount === null ? null : -amount, "Credit card payment", r.CreditCardAccountRef?.name ? `To ${r.CreditCardAccountRef.name}` : null, "creditcardpayment", "from");
        add(r.CreditCardAccountRef, amount, "Credit card payment", r.BankAccountRef?.name ? `From ${r.BankAccountRef.name}` : null, "creditcardpayment", "to");
        break;
      }
      case "Transfer": {
        const amount = toCents(r.Amount);
        add(r.FromAccountRef, amount === null ? null : -amount, "Transfer", r.ToAccountRef?.name ? `To ${r.ToAccountRef.name}` : null, "transfer", "from");
        add(r.ToAccountRef, amount, "Transfer", r.FromAccountRef?.name ? `From ${r.FromAccountRef.name}` : null, "transfer", "to");
        break;
      }
    }
  }
  return out;
}

type QbHistoryLineRow = {
  Amount?: number | string;
  DetailType?: string;
  Description?: string;
  AccountBasedExpenseLineDetail?: { AccountRef?: QbRef; TaxCodeRef?: QbRef };
  DepositLineDetail?: { AccountRef?: QbRef; Entity?: QbRef; TaxCodeRef?: QbRef };
};
interface QbHistoryRow extends QbEntryRow {
  Line?: QbHistoryLineRow[];
}

/**
 * Pure: the coded lines in one query answer, for learning how the company
 * codes. Item lines (no account) and deposit lines that only carry payments
 * (no account) are left out.
 */
export function historyFromQbAnswer(entity: (typeof QB_HISTORY_ENTITIES)[number], data: Record<string, unknown>): HistoryLine[] {
  const rows = rowsOf(data, entity) as QbHistoryRow[];
  const out: HistoryLine[] = [];
  for (const r of rows) {
    const id = r.Id === undefined || r.Id === null ? "" : String(r.Id);
    const date = typeof r.TxnDate === "string" ? r.TxnDate.slice(0, 10) : "";
    if (!id || !ISO_DATE.test(date)) continue;
    const ref = (x: QbRef | undefined) => (x?.value !== undefined && x.value !== null && x.value !== "" ? String(x.value) : null);
    if (entity === "BillPayment") {
      const cents = toCents(r.TotalAmt);
      if (!cents) continue;
      out.push({
        entity, id, line: 0, date, amountCents: Math.abs(cents),
        vendorId: ref(r.VendorRef), vendorName: r.VendorRef?.name?.trim() || null,
        accountId: null, taxCodeId: null,
        bankAccountId: ref(r.CheckPayment?.BankAccountRef ?? r.CreditCardPayment?.CCAccountRef),
        credit: false, dominant: true, description: r.PrivateNote?.trim() || null,
      });
      continue;
    }
    if (entity === "CreditCardPayment") {
      // Paying the card from the bank: no GL account, kept so the memory knows the bank line.
      const cents = toCents(r.Amount);
      if (!cents) continue;
      out.push({
        entity, id, line: 0, date, amountCents: Math.abs(cents),
        vendorId: null, vendorName: r.CreditCardAccountRef?.name?.trim() || null,
        accountId: null, taxCodeId: null, bankAccountId: ref(r.BankAccountRef),
        credit: false, dominant: true, description: r.PrivateNote?.trim() || null,
      });
      continue;
    }
    const lines: HistoryLine[] = [];
    (r.Line ?? []).forEach((l, i) => {
      const detail = entity === "Deposit" ? l.DepositLineDetail : l.AccountBasedExpenseLineDetail;
      const account = ref(detail?.AccountRef);
      const cents = toCents(l.Amount);
      if (!account || !cents) return;
      const who = entity === "Deposit" ? (l.DepositLineDetail?.Entity ?? undefined) : entity === "Bill" ? r.VendorRef : r.EntityRef;
      lines.push({
        entity, id, line: i, date, amountCents: Math.abs(cents),
        vendorId: ref(who), vendorName: who?.name?.trim() || null,
        accountId: account, taxCodeId: ref(detail?.TaxCodeRef),
        bankAccountId: entity === "Bill" ? null : ref(entity === "Deposit" ? r.DepositToAccountRef : r.AccountRef),
        credit: entity === "Purchase" && r.Credit === true,
        dominant: false,
        description: l.Description?.trim() || r.PrivateNote?.trim() || null,
      });
    });
    const biggest = lines.reduce<HistoryLine | null>((best, l) => (!best || l.amountCents > best.amountCents ? l : best), null);
    if (biggest) biggest.dominant = true;
    out.push(...lines);
  }
  return out;
}

/** Every page of one entity's answers dated from..to. An optional entity QuickBooks refuses reads as none. */
async function queryAll(ctx: LedgerContext, entity: QbEntity, from: string, to: string): Promise<Record<string, unknown>[]> {
  const names = QUERY_NAMES[entity] ?? [entity];
  for (const [n, name] of names.entries()) {
    const pages: Record<string, unknown>[] = [];
    try {
      for (let page = 0; page < ENTRY_MAX_PAGES; page++) {
        const data = await call(ctx, buildQbEntryQuery(name, from, to, page * ENTRY_PAGE + 1));
        pages.push(data);
        if (rowsOf(data, entity).length < ENTRY_PAGE) break;
      }
      return pages;
    } catch (error) {
      // An optional entity QuickBooks refuses under this name: try the next name, else read none.
      if (OPTIONAL_ENTITIES.has(entity) && error instanceof LedgerError && error.code === "validation") {
        if (n === names.length - 1) return [];
        continue;
      }
      throw error;
    }
  }
  return [];
}

const rateCache = new Map<string, { at: number; rates: TaxComponent[] }>();

/**
 * The rates inside a tax code, from QuickBooks, kept an hour per company.
 * Bank lines use the purchase rates (see buildQbRequest). A failed read posts
 * as before, without tax lines.
 */
async function taxComponents(ctx: LedgerContext, taxCodeId: string, list: "purchase" | "sales"): Promise<TaxComponent[] | null> {
  if (!QB_ID.test(taxCodeId)) return null;
  const key = `${ctx.tenantId}:${taxCodeId}:${list}`;
  const hit = rateCache.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.rates;
  const code = await call(ctx, { method: "GET", path: "/query", query: { query: `select * from TaxCode where Id = '${taxCodeId}'` } });
  type Detail = { TaxRateRef?: { value?: string } };
  const c = (code.QueryResponse as { TaxCode?: { PurchaseTaxRateList?: { TaxRateDetail?: Detail[] }; SalesTaxRateList?: { TaxRateDetail?: Detail[] } }[] } | undefined)?.TaxCode?.[0];
  const ids = ((list === "purchase" ? c?.PurchaseTaxRateList : c?.SalesTaxRateList)?.TaxRateDetail ?? []).map((d) => d.TaxRateRef?.value).filter((v): v is string => Boolean(v && QB_ID.test(v)));
  if (ids.length === 0) return null;
  const rates = await call(ctx, { method: "GET", path: "/query", query: { query: `select * from TaxRate where Id in (${ids.map((i) => `'${i}'`).join(",")})` } });
  const byId = new Map(((rates.QueryResponse as { TaxRate?: { Id: string; RateValue?: number }[] } | undefined)?.TaxRate ?? []).map((r) => [String(r.Id), Number(r.RateValue ?? 0)]));
  const out = ids.map((id) => ({ rateId: id, percent: byId.get(id) ?? 0 }));
  rateCache.set(key, { at: Date.now(), rates: out });
  return out;
}

export const quickbooks: LedgerAdapter = {
  async listAccounts(ctx) {
    const out: LedgerAccount[] = [];
    for (let start = 1; ; start += 1000) {
      const data = await call(ctx, { method: "GET", path: "/query", query: { query: `select * from Account where Active = true STARTPOSITION ${start} MAXRESULTS 1000` } });
      const rows = ((data.QueryResponse as { Account?: Record<string, unknown>[] } | undefined)?.Account ?? []) as {
        Id: string;
        Name: string;
        FullyQualifiedName?: string;
        AccountType: string;
        AccountSubType?: string;
        Description?: string;
        CurrencyRef?: { value?: string };
        SubAccount?: boolean;
        ParentRef?: { value?: string };
      }[];
      for (const a of rows) {
        out.push({
          id: String(a.Id),
          name: a.FullyQualifiedName || a.Name,
          kind: kindOf(a.AccountType),
          type: a.AccountType,
          currency: a.CurrencyRef?.value ?? null,
          parentId: a.SubAccount && a.ParentRef?.value ? String(a.ParentRef.value) : null,
          subtype: a.AccountSubType ?? null,
          description: a.Description?.trim() || null,
        });
      }
      if (rows.length < 1000) break;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },

  async companyInfo(ctx) {
    const data = await call(ctx, { method: "GET", path: "/query", query: { query: "select * from CompanyInfo" } });
    const info = ((data.QueryResponse as { CompanyInfo?: Record<string, unknown>[] } | undefined)?.CompanyInfo ?? [])[0] as { Country?: string; CompanyAddr?: { Country?: string } } | undefined;
    const prefs = await call(ctx, { method: "GET", path: "/query", query: { query: "select * from Preferences" } }).catch(() => null);
    const currency = ((prefs?.QueryResponse as { Preferences?: { CurrencyPrefs?: { HomeCurrency?: { value?: string } } }[] } | undefined)?.Preferences ?? [])[0]?.CurrencyPrefs?.HomeCurrency?.value ?? null;
    return { country: info?.Country ?? info?.CompanyAddr?.Country ?? null, homeCurrency: currency };
  },

  async exchangeRate(ctx, currency, date) {
    // An empty answer means neither the company's own list nor QuickBooks' has a rate for that day.
    const data = await call(ctx, { method: "GET", path: "/exchangerate", query: { sourcecurrencycode: currency, asofdate: date } });
    const rate = Number((data?.ExchangeRate as { Rate?: number | string } | undefined)?.Rate);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  },

  async paidBills(ctx, billIds) {
    const answers = await Promise.all(buildQbBillBalanceQueries(billIds).map((req) => call(ctx, req)));
    return answers.flatMap(paidFromQbAnswer);
  },

  async entriesBetween(ctx, from, to) {
    const out: LedgerEntry[] = [];
    for (const entity of QB_ENTRY_ENTITIES) {
      for (const data of await queryAll(ctx, entity, from, to)) out.push(...entriesFromQbAnswer(entity, data, APP[envOf(ctx)]));
    }
    return out;
  },

  async openBills(ctx) {
    const since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const out: OpenBill[] = [];
    for (let page = 0; page < ENTRY_MAX_PAGES; page++) {
      const data = await call(ctx, buildQbOpenBillsQuery(since, page * ENTRY_PAGE + 1));
      out.push(...openBillsFromQbAnswer(data));
      if (rowsOf(data, "Bill").length < ENTRY_PAGE) break;
    }
    return out;
  },

  async openInvoices(ctx) {
    const read = async (since: string | null) => {
      const out: OpenInvoice[] = [];
      for (let page = 0; page < ENTRY_MAX_PAGES; page++) {
        const data = await call(ctx, buildQbOpenInvoicesQuery(since, page * ENTRY_PAGE + 1));
        out.push(...openInvoicesFromQbAnswer(data));
        if (rowsOf(data, "Invoice").length < ENTRY_PAGE) break;
      }
      return out;
    };
    try {
      return await read(null);
    } catch (error) {
      // A company that refuses the Balance filter still gets the last year's invoices, as before.
      if (!(error instanceof LedgerError && error.code === "validation")) throw error;
      return read(new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10));
    }
  },

  async customers(ctx) {
    const out: LedgerCustomer[] = [];
    for (let page = 0; page < ENTRY_MAX_PAGES; page++) {
      const data = await call(ctx, buildQbCustomersQuery(page * ENTRY_PAGE + 1));
      out.push(...customersFromQbAnswer(data));
      if (rowsOf(data, "Customer").length < ENTRY_PAGE) break;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },

  async createCustomer(ctx, name) {
    const data = await call(ctx, { method: "POST", path: "/customer", body: { DisplayName: name.slice(0, 100) } });
    const c = data.Customer as { Id?: string | number; DisplayName?: string; CurrencyRef?: { value?: string } } | undefined;
    if (c?.Id == null) throw new LedgerError("QuickBooks answered without an id for the new customer.", "unknown", "unavailable");
    return { id: String(c.Id), name: c.DisplayName ?? name, currency: c.CurrencyRef?.value ?? null };
  },

  async historyBetween(ctx, from, to) {
    const out: HistoryLine[] = [];
    for (const entity of QB_HISTORY_ENTITIES) {
      for (const data of await queryAll(ctx, entity, from, to)) out.push(...historyFromQbAnswer(entity, data));
    }
    return out;
  },

  async post(ctx, posting, idempotencyKey): Promise<PostedEntry> {
    // The code's purchase rates, for money out and money in alike (see buildQbRequest).
    const rates = (posting.kind === "expense" || posting.kind === "deposit") && posting.taxCodeId && posting.taxRate ? await taxComponents(ctx, posting.taxCodeId, "purchase").catch(() => null) : null;
    const { entity, request } = buildQbRequest(posting, idempotencyKey, rates);
    const data = await call(ctx, request);
    const id = (data[entity] as { Id?: string } | undefined)?.Id;
    if (!id) throw new LedgerError("QuickBooks answered without an id for the new entry.", "unknown", "unavailable");
    const path = entity === "Purchase" && posting.kind === "deposit" ? "creditcardcredit" : APP_PATH[entity];
    return { externalId: String(id), url: `${APP[envOf(ctx)]}/${path}?txnId=${encodeURIComponent(String(id))}` };
  },
};
