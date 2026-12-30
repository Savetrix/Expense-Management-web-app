// 23 Dec: money in → pick the customer → tick that customer's open invoices →
// Match → one payment linked to every ticked invoice (Saurabh, copying QuickBooks).
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { canAddCustomer, customerNotice } from "../components/v2/bankTransactions/customerBox";
import { bankLineGlChoices, MATCH_OPTION } from "../components/v2/bankTransactions/glList";
import { closedBills, customerInvoicesFor, invoiceMatchCheck, invoicesLeft, matchLabel, withLedgerInvoices } from "../components/v2/bankTransactions/matching";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { tidyBankText } from "../lib/bankText";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { setNamedMapping } from "../lib/bankFeeds/ledgerMappings";
import { buildQbCustomersQuery, buildQbOpenInvoicesQuery, buildQbRequest, customersFromQbAnswer } from "../lib/bankFeeds/ledger/quickbooks";
import { ledgerInvoiceRef, ledgerInvoicesRef, matchParts, parseLedgerInvoiceRef, type LedgerAccount, type LedgerAdapter, type OpenInvoice, type Posting } from "../lib/bankFeeds/ledger/types";
import { buildXeroRequest } from "../lib/bankFeeds/ledger/xero";
import { postLines, type PostingServices } from "../lib/bankFeeds/posting";
import { decide, importCsv, listTransactions, readPatch, toView } from "../lib/bankFeeds/transactions";
import { matchRefOf } from "../lib/chatbot/bankTools";
import { BANK_TEST_DATABASE_URL as URL, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

// His case: Kayana with three open invoices (and one paid), a second customer with one, a third with none.
const OPEN: OpenInvoice[] = [
  { invoiceId: "301", customerId: "K", customerName: "Kayana Canada Inc.", number: "INV2026-009", date: "2026-11-02", balance: 1500, currency: "CAD" },
  { invoiceId: "302", customerId: "K", customerName: "Kayana Canada Inc.", number: "INV2026-010", date: "2026-11-20", balance: 1020, currency: "CAD" },
  { invoiceId: "303", customerId: "K", customerName: "Kayana Canada Inc.", number: "INV2026-011", date: "2020-03-01", balance: 226, currency: "USD" },
  { invoiceId: "401", customerId: "I", customerName: "Information Solutions Group Inc.", number: "1042", date: "2026-12-01", balance: 4520, currency: "CAD" },
];
const deposit = (over: Partial<BankTransaction> = {}) => ({ id: "t1", date: "2026-12-10", description: "E-TRANSFER KAYANA", accountName: "Wise CAD", amount: 2520, status: "review", source: "csv", ...over }) as BankTransaction;

describe("customers in the Vendor / Customer box", () => {
  it("asks QuickBooks for every field of active customers, and reads them from the answer", () => {
    const q = String(buildQbCustomersQuery().query?.query);
    assert.match(q, /^select \* from Customer where Active = true/);
    const rows = customersFromQbAnswer({ QueryResponse: { Customer: [{ Id: 9, DisplayName: "Kayana Canada Inc.", CurrencyRef: { value: "USD" }, Balance: 0, PrimaryEmailAddr: { Address: "a@b.c" } }, { Id: 10 }] } });
    assert.deepEqual(rows, [{ id: "9", name: "Kayana Canada Inc.", currency: "USD" }]);
  });

  it("says when the list couldn't be loaded, offers Try again, and offers no new customer until it is there", () => {
    let retried = 0;
    const failed = customerNotice({ state: "failed", message: "QuickBooks didn't answer." }, "QuickBooks", () => retried++);
    assert.match(failed?.text ?? "", /Customers couldn't be loaded from QuickBooks: QuickBooks didn't answer\./);
    failed?.action?.onClick();
    assert.equal(retried, 1);
    assert.match(customerNotice({ state: "loading" }, "Xero")?.text ?? "", /Loading customers from Xero/);
    assert.equal(customerNotice({ state: "ready" }, "QuickBooks"), undefined);
    assert.equal(canAddCustomer({ state: "failed", message: "x" }), false);
    assert.equal(canAddCustomer({ state: "loading" }), false);
    assert.equal(canAddCustomer({ state: "ready" }), true);
  });
});

describe("the customer's open invoices", () => {
  const candidates = withLedgerInvoices([], OPEN);

  it("lists every open invoice of the picked customer, old ones too, with their currency", () => {
    const mine = customerInvoicesFor(deposit({ customerId: "K" }), candidates, new Set());
    assert.deepEqual(mine.map((c) => c.number).sort(), ["INV2026-009", "INV2026-010", "INV2026-011"]);
    assert.equal(mine.find((c) => c.number === "INV2026-011")?.currency, "USD");
    assert.equal(customerInvoicesFor(deposit({ customerId: "NONE" }), candidates, new Set()).length, 0, "a customer with no open invoice");
  });

  it("asks QuickBooks for open invoices of any date", () => {
    assert.match(String(buildQbOpenInvoicesQuery(null).query?.query), /where Balance > '0' /);
    assert.match(String(buildQbOpenInvoicesQuery("2025-12-23").query?.query), /TxnDate >= '2025-12-23'/);
  });

  it("invoices another line pays in full aren't offered again, and the match reads 'INV2026-009 + 1 more'", () => {
    const ref = ledgerInvoicesRef(["301", "302"], "K");
    const other = { id: "t9", status: "matched", matchedInvoiceId: ref } as BankTransaction;
    const left = invoicesLeft(candidates, [other]);
    assert.deepEqual(customerInvoicesFor(deposit({ customerId: "K" }), left, closedBills([other], left, new Set())).map((c) => c.number), ["INV2026-011"]);
    assert.equal(matchLabel(ref, new Map(candidates.map((c) => [c.id, c]))), "#INV2026-009 + 1 more");
  });
});

describe("the running total: Match only when the difference is zero", () => {
  const c = withLedgerInvoices([], OPEN);
  const pick = (...ids: string[]) => ids.map((id) => c.find((x) => x.billId === id)!);

  it("two invoices that add up to the deposit: Match, as one ref", () => {
    const r = invoiceMatchCheck(deposit(), pick("301", "302"), "CAD");
    assert.deepEqual([r.bank, r.selected, r.difference, r.canMatch, r.partPayment], [2520, 2520, 0, true, false]);
    assert.equal(r.ref, "ledgerinv:301,302:K");
  });

  it("a difference in amount: no Match, and it says why", () => {
    const r = invoiceMatchCheck(deposit(), pick("401"), "CAD");
    assert.equal(r.canMatch, true, "one invoice for more than the deposit is the part payment the person confirms");
    assert.equal(r.partPayment, true);
    const more = invoiceMatchCheck(deposit({ amount: 3000 }), pick("301", "302"), "CAD");
    assert.equal(more.canMatch, false);
    assert.match(more.reason ?? "", /more than the invoices ticked/);
    const over = invoiceMatchCheck(deposit({ amount: 1000 }), pick("301", "302"), "CAD");
    assert.equal(over.canMatch, false);
  });

  it("a difference in currency: no Match, in plain words", () => {
    const r = invoiceMatchCheck(deposit({ amount: 226 }), pick("303"), "CAD");
    assert.equal(r.canMatch, false);
    assert.match(r.reason ?? "", /#INV2026-011 is in USD, but this bank account is in CAD/);
  });

  it("invoices from two customers: refused", () => {
    const r = invoiceMatchCheck(deposit({ amount: 6020 }), pick("301", "401"), "CAD");
    assert.equal(r.canMatch, false);
    assert.match(r.reason ?? "", /one customer/);
    assert.match(matchRefOf({ invoiceIds: [ledgerInvoiceRef(OPEN[0]), ledgerInvoiceRef(OPEN[3])] }), /^!All the invoices/);
  });
});

describe("the saved match", () => {
  it("names each invoice and the one customer; at most 25, no repeats", () => {
    assert.deepEqual(parseLedgerInvoiceRef("ledgerinv:301,302:K"), { invoiceId: "301", invoiceIds: ["301", "302"], customerId: "K" });
    assert.deepEqual(matchParts("ledgerinv:301,302:K"), ["ledgerinv:301:K", "ledgerinv:302:K"]);
    assert.equal(parseLedgerInvoiceRef("ledgerinv:301,301:K"), null);
    const many = Array.from({ length: 26 }, (_, i) => String(i));
    assert.equal(parseLedgerInvoiceRef(ledgerInvoicesRef(many, "K")), null);
    assert.equal(readPatch({ status: "matched", matchedInvoiceId: ledgerInvoicesRef(many, "K") }), "Pick up to 25 invoices from one customer.");
    assert.equal(matchRefOf({ invoiceIds: [ledgerInvoiceRef(OPEN[0]), ledgerInvoiceRef(OPEN[1])] }), "ledgerinv:301,302:K");
  });

  it("QuickBooks: one payment with a line per invoice; Xero: one batch deposit", () => {
    const posting: Posting = { kind: "customerPayment", date: "2026-12-10", amount: 2520, memo: "E-TRANSFER KAYANA", currency: "CAD", bankAccount: { id: "91", isCard: false }, customerId: "K", invoices: [{ invoiceId: "301", amount: 1500 }, { invoiceId: "302", amount: 1020 }] };
    const qb = buildQbRequest(posting, "sx-1-1").request.body as { TotalAmt: number; Line: { Amount: number; LinkedTxn: { TxnId: string }[] }[] };
    assert.equal(qb.TotalAmt, 2520);
    assert.deepEqual(qb.Line.map((l) => [l.Amount, l.LinkedTxn[0].TxnId]), [[1500, "301"], [1020, "302"]]);
    const xero = buildXeroRequest(posting, "sx-1-1");
    assert.equal(xero.request.path, "/BatchPayments");
    assert.equal(xero.collection, "BatchPayments");
    const batch = (xero.request.body as { BatchPayments: { Account: { AccountID: string }; Payments: { Invoice: { InvoiceID: string }; Amount: number }[] }[] }).BatchPayments[0];
    assert.equal(batch.Account.AccountID, "91");
    assert.deepEqual(batch.Payments.map((p) => [p.Invoice.InvoiceID, p.Amount]), [["301", 1500], ["302", 1020]]);
  });
});

describe("GL account / Match on money in", () => {
  const CHART = [
    { id: "35", name: "Wise CAD", kind: "bank" as const, type: "Bank", currency: "CAD" },
    { id: "7", name: "Meals", kind: "expense" as const, type: "Expense", currency: null },
    { id: "70", name: "Sales", kind: "income" as const, type: "Income", currency: null },
    { id: "77", name: "Due to Shareholders", kind: "other" as const, type: "Other Current Liability", currency: null },
    { id: "80", name: "Owner's equity", kind: "other" as const, type: "Equity", currency: null },
    { id: "51", name: "Accounts Receivable (A/R)", kind: "receivable" as const, type: "Accounts Receivable", currency: null },
  ];
  it("income first, then liabilities and equity, then Accounts Receivable (which opens the match), then the rest", () => {
    const ids = bankLineGlChoices({ chart: CHART, backendGl: [], lineLedgerId: "35", moneyIn: true }).map((c) => c.id);
    assert.deepEqual(ids, ["70", "77", "80", "51", "7"]);
    assert.ok(!bankLineGlChoices({ chart: CHART, backendGl: [], lineLedgerId: "35", moneyIn: false }).some((c) => c.id === "51"), "money out still leaves A/R out");
    assert.equal(MATCH_OPTION, "__match__");
  });
});

// ── on the database ──────────────────────────────────────────────────────

const QB = "qb-money-in";
const LEDGER: LedgerAccount[] = [{ id: "91", name: "Wise CAD", kind: "bank", type: "Bank", currency: "CAD" }];

function fake(open: OpenInvoice[] = OPEN) {
  const calls: Posting[] = [];
  let reads = 0;
  const adapter: LedgerAdapter = {
    listAccounts: async () => LEDGER,
    paidBills: async () => [],
    entriesBetween: async () => [],
    post: async (_ctx, posting) => {
      calls.push(posting);
      return { externalId: `pay-${calls.length}`, url: null };
    },
  };
  const svc: PostingServices = {
    ledger: { provider: "quickbooks", tenantId: "R1", accessToken: "at", environment: "sandbox", shortCode: null },
    adapter,
    vendorIds: async () => new Map(),
    taxRates: async () => new Map(),
    bill: async () => null,
    openInvoices: async () => {
      reads++;
      return open;
    },
  };
  return { svc, calls, reads: () => reads };
}

describe("23 Dec money in, on the database", { skip: URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  before(async () => {
    await resetBankTestDatabase(URL as string);
    await __closeBankDbForTests();
    db = await openTestDb(URL as string);
  });
  after(async () => {
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    await clearBankTestData(db);
    await db.companyLists.updateOne({ _id: QB }, { $set: { homeCurrency: "CAD" } }, { upsert: true });
    await setNamedMapping(db, { qbConnectionId: QB, accountLabel: "Wise CAD", ledger: { id: "91", name: "Wise CAD" }, userId: "u1" });
  });

  const seed = async (description: string, amount: number) => {
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Wise CAD", rows: [{ date: "2026-12-10", description, amount }] });
    return (await listTransactions(db, QB)).find((l) => l.description === tidyBankText(description)) as ReturnType<typeof toView>;
  };
  const match = (id: string, ref: string) => decide(db, { qbConnectionId: QB, id, userId: "u1", patch: { status: "matched", matchedInvoiceId: ref, customerId: "K" } });

  it("several invoices of one customer post one payment, once, even on a double click", async () => {
    const line = await seed("E-TRANSFER KAYANA", 2520);
    assert.ok((await match(line.id, ledgerInvoicesRef(["301", "302"], "K"))).ok);
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id, line.id], userId: "u1" });
    assert.ok(out.ok, out.error);
    await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(calls.length, 1);
    const p = calls[0] as Extract<Posting, { kind: "customerPayment" }>;
    assert.equal(p.customerId, "K");
    assert.deepEqual(p.invoices, [{ invoiceId: "301", amount: 1500 }, { invoiceId: "302", amount: 1020 }]);
  });

  it("a second line can be matched to an invoice, but nothing goes over what is owed (30 Dec: one invoice, several payments)", async () => {
    const a = await seed("E-TRANSFER KAYANA", 2520);
    const b = await seed("KAYANA AGAIN", 1500);
    assert.ok((await match(a.id, ledgerInvoicesRef(["301", "302"], "K"))).ok);
    assert.ok((await match(b.id, ledgerInvoiceRef(OPEN[0]))).ok);
    // The first payment is going out right now.
    await db.txns.updateOne({ _id: a.id }, { $set: { postingStatus: "processing" } });
    const { svc, calls } = fake();
    const [r] = await postLines(db, svc, { qbConnectionId: QB, ids: [b.id], userId: "u1" });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /Another payment on invoice #INV2026-009 is still being sent/);
    assert.equal(calls.length, 0);
  });

  it("refused before anything is sent: a difference in amount, a difference in currency, two customers, an invoice paid since", async () => {
    const cases: [string, number, string, RegExp][] = [
      ["SHORT", 2000, ledgerInvoicesRef(["301", "302"], "K"), /add up to 2520\.00, but this line is 2000\.00/],
      ["OVER", 1600, ledgerInvoiceRef(OPEN[0]), /more than the 1500\.00 still owed on invoice #INV2026-009/],
      ["USD INVOICE", 226, ledgerInvoiceRef(OPEN[2]), /#INV2026-011 is in USD, but "Wise CAD" is in CAD/],
      ["TWO CUSTOMERS", 6020, "ledgerinv:301,401:K", /same customer/],
      ["PAID SINCE", 999, ledgerInvoiceRef({ invoiceId: "399", customerId: "K" }), /paid already/],
    ];
    for (const [description, amount, ref, why] of cases) {
      const line = await seed(description, amount);
      assert.ok((await match(line.id, ref)).ok, description);
      const { svc, calls } = fake();
      const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
      assert.equal(out.ok, false, description);
      assert.equal(calls.length, 0, description);
      assert.match(out.error ?? "", why, description);
      await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "review" } });
    }
  });

  it("one invoice paid in part: the bank amount is recorded against it (the confirmed part payment)", async () => {
    const line = await seed("PART PAYMENT", 1000);
    assert.ok((await match(line.id, ledgerInvoiceRef(OPEN[3]))).ok);
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.ok(out.ok, out.error);
    assert.deepEqual((calls[0] as Extract<Posting, { kind: "customerPayment" }>).invoices, [{ invoiceId: "401", amount: 1000 }]);
  });

  it("a reason saved before the fix no longer shows empty brackets", async () => {
    const line = await seed("SAURABH KALPASI ()", 50);
    await db.txns.updateOne({ _id: line.id }, { $set: { suggestion: { kind: "deposit", reason: "New payee — no earlier decisions for SAURABH KALPASI () to learn from." } } });
    const doc = await db.txns.findOne({ _id: line.id });
    assert.equal((toView(doc!).suggestion as { reason: string }).reason, "New payee — no earlier decisions for SAURABH KALPASI to learn from.");
  });
});
