// A pretend QuickBooks Online for tests only (30 Dec: the real sandbox can't be
// signed in to). It behaves as Intuit's documentation says, not as our code
// expects, and the app reaches it only when a test sets QBO_API_BASE.
//   - an entry in a foreign currency without an ExchangeRate is refused;
//   - an entry in another currency than its bank account is refused;
//   - /exchangerate answers per currency and date, or empty when there is none;
//   - a payment lowers the balance of what it is linked to; paying more than is
//     owed is taken and left as credit, as the docs say, so our own check has to stop it;
//   - a repeated requestid gets the first answer again, refusals included.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Row = Record<string, unknown> & { Id: string };
type Ref = { value: string; name?: string };

export interface PretendQuickBooks {
  /** For QBO_API_BASE. */
  base: string;
  tables: Record<string, Row[]>;
  /** "USD:2026-12-04" → home currency units for one USD. */
  rates: Map<string, number>;
  /** Every rate asked for: "USD:2026-12-04". */
  rateReads: string[];
  /** Every write received, replays included. */
  writes: { entity: string; requestId: string | null; body: Record<string, unknown>; status: number; replayed: boolean }[];
  /** Money received beyond what was owed: should always be 0. */
  credit: number;
  /** The next write is done, but its answer never arrives (a timeout). */
  loseNextAnswer: boolean;
  /** Refuses every write with these words until cleared. */
  refuseWith: string | null;
  add(entity: string, row: Omit<Row, "Id"> & { Id?: string }): Row;
  close(): Promise<void>;
}

const HOME = "CAD";
const ENTITY_OF: Record<string, string> = { purchase: "Purchase", deposit: "Deposit", billpayment: "BillPayment", payment: "Payment", transfer: "Transfer", customer: "Customer", bill: "Bill" };
const cents = (n: unknown) => Math.round(Number(n ?? 0) * 100);

class Refused extends Error {
  constructor(readonly fault: { Message: string; Detail: string; code: string }) {
    super(fault.Detail);
  }
}
const refuse = (Message: string, Detail: string, code = "6000"): never => {
  throw new Refused({ Message, Detail, code });
};

/** `select * from X where A = 'v' and B >= 'v' STARTPOSITION n MAXRESULTS m`, the little of the query language the app uses. */
function runQuery(tables: Record<string, Row[]>, query: string): Record<string, unknown> {
  const m = /^select .+? from (\w+)(?: where (.+?))?(?: STARTPOSITION (\d+))?(?: MAXRESULTS (\d+))?$/i.exec(query.trim());
  if (!m) return refuse("Error parsing query", `QueryParserError: ${query}`, "4000");
  const [, entity, where, start = "1", max = "100"] = m;
  const tests = (where?.split(/ and /i) ?? []).map((clause) => {
    const list = /^(\w+) in \((.+)\)$/i.exec(clause.trim());
    if (list) {
      const ids = new Set(list[2].split(",").map((v) => v.trim().replace(/^'|'$/g, "")));
      return (r: Row) => ids.has(String(r[list[1]]));
    }
    const c = /^(\w+) (>=|<=|>|<|=) (.+)$/.exec(clause.trim());
    if (!c) return refuse("Error parsing query", `QueryParserError: ${clause}`, "4000");
    const [, field, op, raw] = c;
    const value = raw.replace(/^'|'$/g, "");
    return (r: Row) => {
      const have = r[field] ?? (field === "Active" ? true : undefined);
      if (op === "=") return String(have) === value;
      const [a, b] = typeof have === "number" ? [have, Number(value)] : [String(have), value];
      return op === ">" ? a > b : op === "<" ? a < b : op === ">=" ? a >= b : a <= b;
    };
  });
  const rows = (tables[entity] ?? []).filter((r) => tests.every((t) => t(r)));
  const page = rows.slice(Number(start) - 1, Number(start) - 1 + Number(max));
  return { QueryResponse: page.length ? { [entity]: page, startPosition: Number(start), maxResults: page.length } : {} };
}

export async function startPretendQuickBooks(port = 0): Promise<PretendQuickBooks> {
  let nextId = 1000;
  const answered = new Map<string, { status: number; data: unknown }>();
  const qb: PretendQuickBooks = {
    base: "",
    tables: {
      CompanyInfo: [{ Id: "1", CompanyName: "Pretend Company", Country: "CA" }],
      Preferences: [{ Id: "1", CurrencyPrefs: { MultiCurrencyEnabled: true, HomeCurrency: { value: HOME } } }],
    },
    rates: new Map(),
    rateReads: [],
    writes: [],
    credit: 0,
    loseNextAnswer: false,
    refuseWith: null,
    add(entity, row) {
      const saved = { ...row, Id: row.Id ?? String(nextId++) } as Row;
      (qb.tables[entity] ??= []).push(saved);
      return saved;
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };

  const account = (ref: unknown) => {
    const id = (ref as Ref | undefined)?.value;
    return qb.tables.Account?.find((a) => a.Id === id) ?? refuse("Invalid Reference Id", `Invalid Reference Id : Accounts element id ${id} not found`, "2500");
  };
  const currencyOf = (row: Row) => (row.CurrencyRef as Ref | undefined)?.value ?? HOME;

  /** The currency rules every entry but a transfer follows. */
  const checkCurrency = (body: Record<string, unknown>, bankRef: unknown): string => {
    const currency = (body.CurrencyRef as Ref | undefined)?.value ?? HOME;
    if (currencyOf(account(bankRef)) !== currency) refuse("A business validation error has occurred while processing your request", "Business Validation Error: You can use one foreign currency per transaction.");
    // His words, 30 Dec, spelling mistake and all.
    if (currency !== HOME && !(Number(body.ExchangeRate) > 0)) refuse("Curreny, ExchangeRate is missing.", "The currency and exchange rate are required for transaction in foreign currency.", "2410");
    return currency;
  };

  /** Pays the linked bills or invoices, lowering their balances. */
  const pay = (body: Record<string, unknown>, entity: "Bill" | "Invoice", currency: string) => {
    const lines = (body.Line as { Amount: number; LinkedTxn: { TxnId: string; TxnType: string }[] }[]) ?? [];
    const targets = lines.map((l) => {
      const row = qb.tables[entity]?.find((r) => r.Id === l.LinkedTxn[0].TxnId) ?? refuse("Object Not Found", `Object Not Found : ${entity} ${l.LinkedTxn[0].TxnId}`, "610");
      if (l.LinkedTxn[0].TxnType !== entity || currencyOf(row) !== currency) refuse("A business validation error has occurred while processing your request", "Business Validation Error: You can use one foreign currency per transaction.");
      return { row, amount: cents(l.Amount) };
    });
    for (const { row, amount } of targets) {
      const left = cents(row.Balance);
      row.Balance = Math.max(0, left - amount) / 100;
      qb.credit += Math.max(0, amount - left) / 100;
    }
  };

  const write = (entity: string, body: Record<string, unknown>): Record<string, unknown> => {
    if (qb.refuseWith) refuse("A business validation error has occurred while processing your request", `Business Validation Error: ${qb.refuseWith}`);
    const lineTotal = ((body.Line as { Amount: number; AccountBasedExpenseLineDetail?: { TaxInclusiveAmt?: number } }[]) ?? []).reduce((s, l) => s + cents(l.AccountBasedExpenseLineDetail?.TaxInclusiveAmt ?? l.Amount), 0) / 100;
    let total = Number(body.TotalAmt ?? lineTotal);
    if (entity === "Purchase") checkCurrency(body, body.AccountRef);
    else if (entity === "Deposit") {
      checkCurrency(body, body.DepositToAccountRef);
      total = lineTotal + Number((body.TxnTaxDetail as { TotalTax?: number } | undefined)?.TotalTax ?? 0);
    } else if (entity === "BillPayment") {
      const bank = (body.CheckPayment as { BankAccountRef?: Ref } | undefined)?.BankAccountRef ?? (body.CreditCardPayment as { CCAccountRef?: Ref } | undefined)?.CCAccountRef;
      pay(body, "Bill", checkCurrency(body, bank));
    } else if (entity === "Payment") pay(body, "Invoice", checkCurrency(body, body.DepositToAccountRef));
    else if (entity === "Transfer") {
      // The Transfer page lists neither field: QuickBooks uses its own saved rate.
      for (const field of ["ExchangeRate", "CurrencyRef"]) if (field in body) refuse("Request has invalid or unsupported property", `Property Name:${field} specified is unsupported or invalid`, "2010");
      account(body.FromAccountRef);
      account(body.ToAccountRef);
    } else if (entity === "Bill" && currencyOf(body as Row) !== HOME && !(Number(body.ExchangeRate) > 0)) {
      refuse("Curreny, ExchangeRate is missing.", "The currency and exchange rate are required for transaction in foreign currency.", "2410");
    }
    const rate = Number(body.ExchangeRate ?? 1);
    const money = entity === "Customer" || entity === "Transfer" ? {} : { TotalAmt: total, HomeTotalAmt: Math.round(total * rate * 100) / 100 };
    return qb.add(entity, { ...body, ...money, ...(entity === "Bill" ? { Balance: total } : {}) });
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://pretend");
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+\//, "").toLowerCase();
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const answer = (run: () => unknown): { status: number; data: unknown } => {
      try {
        return { status: 200, data: run() };
      } catch (error) {
        if (error instanceof Refused) return { status: 400, data: { Fault: { Error: [error.fault], type: "ValidationFault" } } };
        throw error;
      }
    };
    if (req.method === "GET" && path === "query") {
      const { status, data } = answer(() => runQuery(qb.tables, url.searchParams.get("query") ?? ""));
      return send(status, data);
    }
    if (req.method === "GET" && path === "exchangerate") {
      const source = url.searchParams.get("sourcecurrencycode") ?? "";
      const date = url.searchParams.get("asofdate") ?? new Date().toISOString().slice(0, 10);
      qb.rateReads.push(`${source}:${date}`);
      const rate = source === HOME ? 1 : qb.rates.get(`${source}:${date}`);
      return send(200, rate ? { ExchangeRate: { SourceCurrencyCode: source, TargetCurrencyCode: HOME, AsOfDate: date, Rate: rate }, time: new Date().toISOString() } : {});
    }
    const entity = ENTITY_OF[path];
    if (req.method !== "POST" || !entity) return send(404, { Fault: { Error: [{ Message: "Unknown path", Detail: path, code: "404" }] } });
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text) as Record<string, unknown>;
    const requestId = url.searchParams.get("requestid");
    const before = requestId ? answered.get(requestId) : undefined;
    const result = before ?? answer(() => ({ [entity]: write(entity, body) }));
    if (requestId) answered.set(requestId, result);
    qb.writes.push({ entity, requestId, body, status: result.status, replayed: Boolean(before) });
    if (qb.loseNextAnswer) {
      qb.loseNextAnswer = false;
      return res.destroy();
    }
    return send(result.status, result.data);
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error("[pretend quickbooks]", error);
      if (!res.headersSent) res.writeHead(500).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  qb.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return qb;
}

/**
 * Saurabh's case: home currency CAD, one USD and one CAD bank account, the USD
 * vendor with its bill, and a customer whose 4,520.00 invoice is paid in parts.
 */
export function seedSaurabhsCase(qb: PretendQuickBooks): { usdBank: Row; cadBank: Row; bill: Row; invoice: Row; vendor: Row; customer: Row } {
  const usd = { value: "USD" };
  const cad = { value: "CAD" };
  const cadBank = qb.add("Account", { Id: "35", Name: "Wise CAD", AccountType: "Bank", CurrencyRef: cad });
  const usdBank = qb.add("Account", { Id: "36", Name: "Wise USD", AccountType: "Bank", CurrencyRef: usd });
  qb.add("Account", { Id: "41", Name: "USD Visa", AccountType: "Credit Card", CurrencyRef: usd });
  qb.add("Account", { Id: "42", Name: "USD Savings", AccountType: "Bank", CurrencyRef: usd });
  qb.add("Account", { Id: "7", Name: "Subscriptions", AccountType: "Expense", CurrencyRef: cad });
  qb.add("Account", { Id: "8", Name: "Sales", AccountType: "Income", CurrencyRef: cad });
  const vendor = qb.add("Vendor", { Id: "56", DisplayName: "Celonis Inc. (Make.com)", CurrencyRef: usd });
  const customer = qb.add("Customer", { Id: "60", DisplayName: "Kayana Canada Inc.", CurrencyRef: cad, Active: true });
  const bill = qb.add("Bill", { Id: "501", DocNumber: "6CKFOIBJ-0003", VendorRef: { value: "56", name: "Celonis Inc. (Make.com)" }, TxnDate: "2026-12-04", CurrencyRef: usd, ExchangeRate: 1.421282, TotalAmt: 10.59, Balance: 10.59 });
  const invoice = qb.add("Invoice", { Id: "701", DocNumber: "INV2026-007", CustomerRef: { value: "60", name: "Kayana Canada Inc." }, TxnDate: "2026-11-20", CurrencyRef: cad, TotalAmt: 4520, Balance: 4520 });
  qb.rates.set("USD:2026-12-04", 1.421282);
  return { usdBank, cadBank, bill, invoice, vendor, customer };
}
