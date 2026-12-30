// 21 Dec: the Bank screen items Saurabh showed on the call (tracker numbers in
// each test name). Each test reproduces what he saw before the fix.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { tabOf } from "../components/v2/bankTransactions/listView";
import { dialogCandidates, findStrongSuggestions, matchTitle, withLedgerInvoices } from "../components/v2/bankTransactions/matching";
import { ownerPrefill, shareholderAccountIn } from "../components/v2/bankTransactions/lineCoding";
import { buildXeroRequest } from "../lib/bankFeeds/ledger/xero";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { tidyBankText } from "../lib/bankText";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { setNamedMapping } from "../lib/bankFeeds/ledgerMappings";
import { buildQbRequest, openInvoicesFromQbAnswer, qbFaultText } from "../lib/bankFeeds/ledger/quickbooks";
import { LedgerError, ledgerInvoiceRef, type LedgerAccount, type LedgerAdapter, type Posting } from "../lib/bankFeeds/ledger/types";
import { postLines, type PostingServices } from "../lib/bankFeeds/posting";
import { decide, importCsv, listTransactions, TO_REVIEW_FILTER, toView } from "../lib/bankFeeds/transactions";
import reducer from "../store/bankFeeds/bankFeedsSlice";
import { fetchBankTransactions } from "../store/bankFeeds/bankFeedsApi";
import { BANK_TEST_DATABASE_URL as URL, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

describe("#10: no empty brackets after a description", () => {
  it("leaves out empty brackets and keeps real ones", () => {
    assert.equal(tidyBankText("Petro-Canada ()"), "Petro-Canada");
    assert.equal(tidyBankText("SAURABH KALPASI ( )"), "SAURABH KALPASI");
    assert.equal(tidyBankText("Wise () fee"), "Wise fee");
    assert.equal(tidyBankText("Amazon (Prime)"), "Amazon (Prime)");
    assert.equal(tidyBankText(null), "");
  });
});

describe("#1: a posted line never goes back to To review because of a slow reload", () => {
  const row = (over: Partial<BankTransaction>) => ({ id: "t1", date: "2026-12-01", description: "Petro-Canada", accountName: "Wise CAD", amount: -40, status: "review", version: 1, ...over }) as BankTransaction;
  const fulfilled = (transactions: BankTransaction[]) => ({ type: fetchBankTransactions.fulfilled.type, payload: { transactions, qbConnectionId: "qb" } });

  it("keeps the newer copy when an older one arrives late", () => {
    // The reload was asked for while the line was still "ready" (version 2); the post answered first (version 4).
    let state = reducer(undefined, fulfilled([row({ version: 1 })]));
    state = { ...state, transactions: [row({ status: "ready", postingStatus: "posted", version: 4 })] as typeof state.transactions };
    state = reducer(state, fulfilled([row({ status: "ready", version: 2 })]));
    assert.equal(tabOf(state.transactions[0]), "posted");
  });

  it("still takes the server's copy when it is newer, and drops lines the server no longer has", () => {
    let state = reducer(undefined, fulfilled([row({ version: 3 }), row({ id: "gone", version: 1 })]));
    state = reducer(state, fulfilled([row({ status: "excluded", version: 5 })]));
    assert.deepEqual(state.transactions.map((t) => [t.id, t.status]), [["t1", "excluded"]]);
  });
});

describe("#48: a match QuickBooks refused stays in To review", () => {
  it("a refused match is to review; a match waiting for its bill is still in Matched", () => {
    assert.equal(tabOf({ status: "matched", postingStatus: "failed" }), "review");
    assert.equal(tabOf({ status: "matched", postingStatus: undefined }), "matched");
    assert.equal(tabOf({ status: "matched", postingStatus: "posted" }), "matched");
  });
});

// "Pay bill" became "Match" on 28 Dec (it read as if ScanTrix makes a payment); the tooltip still says what happens.
describe("#3: the Match tooltip says what is recorded", () => {
  it("names the bill and the accounting software", () => {
    assert.equal(matchTitle({ number: "0000499102", vendor: "Hydro One" }, "QuickBooks", true), "Matches this line to bill #0000499102 and records the payment on it in QuickBooks");
    assert.match(matchTitle({ number: "", vendor: "Hydro One" }, "Xero", false), /the Hydro One bill; the payment is recorded in Xero when you send it/);
  });
});

describe("Part 2: the 'one foreign currency' error", () => {
  it("shows QuickBooks' real reason first, not the generic line", () => {
    const fault = { Fault: { Error: [{ Message: "A business validation error has occurred while processing your request", Detail: "Business Validation Error: You can use one foreign currency per transaction", code: "6000" }] } };
    assert.equal(qbFaultText(fault), "You can use one foreign currency per transaction");
    assert.equal(qbFaultText({ Fault: { Error: [{ Message: "Stale Object Error", Detail: "You and someone else are editing" }] } }), "You and someone else are editing (Stale Object Error)");
  });

  it("tells QuickBooks the line's currency on the entry", () => {
    const posting: Posting = { kind: "expense", date: "2026-12-15", amount: 6.25, memo: "Desi Meat Maniac", currency: "USD", bankAccount: { id: "90", isCard: false }, vendorId: null, glAccountId: "77", taxCodeId: null, taxRate: null };
    const { request } = buildQbRequest(posting, "sx-1-1");
    assert.deepEqual((request.body as { CurrencyRef?: unknown }).CurrencyRef, { value: "USD" });
    assert.equal("EntityRef" in (request.body as object), false, "no vendor is sent");
    const deposit = buildQbRequest({ ...posting, kind: "deposit" }, "sx-1-1").request.body as { CurrencyRef?: unknown };
    assert.deepEqual(deposit.CurrencyRef, { value: "USD" });
    const noCurrency = buildQbRequest({ ...posting, currency: null }, "sx-1-1").request.body as object;
    assert.equal("CurrencyRef" in noCurrency, false);
  });
});

describe("#55/#56: money in pays a customer invoice", () => {
  const deposit = { id: "t1", date: "2026-12-10", amount: 2520, description: "E-TRANSFER ACME LTD", payee: "", status: "review", matchedInvoiceId: undefined } as unknown as BankTransaction;
  const open = [
    { invoiceId: "201", customerId: "9", customerName: "Acme Ltd", number: "1042", date: "2026-12-08", balance: 2520 },
    { invoiceId: "150", customerId: "9", customerName: "Acme Ltd", number: "0007", date: "2020-03-01", balance: 2520 },
    { invoiceId: "202", customerId: "4", customerName: "Bolt Inc", number: "1043", date: "2026-12-01", balance: 90 },
  ];
  const bill = { id: "inv-1", vendor: "Hydro One", number: "B1", date: "2026-12-09", total: 2520, billId: "145", glAccountId: null, taxCodeId: null };
  const candidates = withLedgerInvoices([bill], open);

  it("the Match list for money in shows customer invoices only, near in amount and date; 2020 only when searched", () => {
    const shown = dialogCandidates(deposit, candidates, new Set(), "");
    assert.deepEqual(shown.map((c) => c.number), ["1042"]);
    assert.ok(dialogCandidates(deposit, candidates, new Set(), "0007").some((c) => c.number === "0007"), "a search finds the old one");
    const out = { ...deposit, amount: -2520 } as BankTransaction;
    assert.deepEqual(dialogCandidates(out, candidates, new Set(), "").map((c) => c.vendor), ["Hydro One"], "money out keeps bills");
  });

  it("one exact fit is suggested; two exact fits are left to the person", () => {
    const recent = withLedgerInvoices([], open.slice(0, 1));
    const [s1] = findStrongSuggestions([deposit], recent);
    assert.equal(s1?.invoice.number, "1042");
    assert.match(matchTitle(s1.invoice, "QuickBooks", true), /invoice #1042 and records the payment/);
    const twin = withLedgerInvoices([], [open[0], { ...open[0], invoiceId: "203", number: "1044" }]);
    assert.equal(findStrongSuggestions([deposit], twin).length, 0);
    assert.equal(findStrongSuggestions([{ ...deposit, amount: 2519.99 } as BankTransaction], recent).length, 0, "a different amount is never suggested");
  });

  it("QuickBooks: a customer payment links the invoice; Xero: a payment on the sales invoice", () => {
    const posting: Posting = { kind: "customerPayment", date: "2026-12-10", amount: 2520, memo: "E-TRANSFER ACME LTD", currency: "CAD", bankAccount: { id: "91", isCard: false }, customerId: "9", invoices: [{ invoiceId: "201", amount: 2520 }] };
    const qb = buildQbRequest(posting, "sx-1-1");
    assert.equal(qb.request.path, "/payment");
    const body = qb.request.body as { CustomerRef: { value: string }; TotalAmt: number; DepositToAccountRef: { value: string }; Line: { LinkedTxn: { TxnId: string; TxnType: string }[] }[] };
    assert.equal(body.CustomerRef.value, "9");
    assert.equal(body.TotalAmt, 2520);
    assert.equal(body.DepositToAccountRef.value, "91");
    assert.deepEqual(body.Line[0].LinkedTxn[0], { TxnId: "201", TxnType: "Invoice" });
    const xero = buildXeroRequest(posting, "sx-1-1");
    assert.match(JSON.stringify(xero.request.body), /"InvoiceID":"201"/);
  });

  it("reads only open invoices from QuickBooks", () => {
    const rows = openInvoicesFromQbAnswer({ QueryResponse: { Invoice: [{ Id: "1", CustomerRef: { value: "9", name: "Acme" }, DocNumber: "1", TxnDate: "2026-12-01", Balance: 10 }, { Id: "2", CustomerRef: { value: "9" }, Balance: 0 }] } });
    assert.deepEqual(rows.map((r) => r.invoiceId), ["1"]);
  });

  it("the owner's own name on money in suggests Due to Shareholders", () => {
    const acct = shareholderAccountIn([{ id: "1", name: "Sales" }, { id: "77", name: "Due to Shareholders" }]);
    const line = { amount: 500, status: "review", postingStatus: undefined, description: "SAURABH KALPASI ()", payee: "", merchantName: "" } as unknown as BankTransaction;
    assert.equal(ownerPrefill(line, { ownerName: "Saurabh Kalpasi", shareholderAccount: acct, touched: false })?.glAccountId, "77");
    assert.equal(ownerPrefill({ ...line, amount: -500 } as BankTransaction, { ownerName: "Saurabh Kalpasi", shareholderAccount: acct, touched: false }), null, "money out is not a contribution");
    assert.equal(ownerPrefill(line, { ownerName: "Saurabh Mehta", shareholderAccount: acct, touched: false }), null, "only the owner's full name");
  });
});

// ── on the database ──────────────────────────────────────────────────────

const QB = "qb-tracker";
const CHART: LedgerAccount[] = [
  { id: "90", name: "Wise USD", kind: "bank", type: "Bank", currency: "USD" },
  { id: "91", name: "Wise CAD", kind: "bank", type: "Bank", currency: "CAD" },
  { id: "77", name: "Due to Shareholders", kind: "other", type: "Other Current Liability", currency: "CAD" },
  { id: "78", name: "Loan from EU partner", kind: "other", type: "Other Current Liability", currency: "EUR" },
  { id: "7", name: "Meals", kind: "expense", type: "Expense", currency: null },
];

function fake(behaviour: (posting: Posting) => void = () => {}) {
  const calls: Posting[] = [];
  const adapter: LedgerAdapter = {
    listAccounts: async () => CHART,
    paidBills: async () => [],
    entriesBetween: async () => [],
    post: async (_ctx, posting) => {
      calls.push(posting);
      behaviour(posting);
      return { externalId: `ext-${calls.length}`, url: null };
    },
  };
  const svc: PostingServices = {
    ledger: { provider: "quickbooks", tenantId: "R1", accessToken: "at", environment: "sandbox", shortCode: null },
    adapter,
    vendorIds: async () => new Map(),
    taxRates: async () => new Map([["zr", 0]]),
    bill: async (id) => (id === "inv-1" ? { billId: "145", vendorId: "56" } : null),
    taxRequired: async () => true,
  };
  return { svc, calls };
}

describe("21 Dec tracker items, on the database", { skip: URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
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
    await setNamedMapping(db, { qbConnectionId: QB, accountLabel: "Wise USD", ledger: { id: "90", name: "Wise USD" }, userId: "u1" });
  });

  const seed = async (description: string, amount: number) => {
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Wise USD", rows: [{ date: "2026-12-15", description, amount }] });
    return (await listTransactions(db, QB))[0];
  };

  it("#10: the screen's view leaves out empty brackets", async () => {
    const line = await seed("Petro-Canada ()", -40);
    assert.equal(line.description, "Petro-Canada");
  });

  it("Part 2: a USD line coded to Due to Shareholders, zero-rated and with no vendor, posts once, in USD", async () => {
    const line = await seed("Desi Meat Maniac ()", -6.25);
    const r = await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "ready", glAccountId: "77", taxCodeId: "zr", vendorId: null } });
    assert.ok(r.ok);
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id, line.id], userId: "u1" });
    assert.ok(out.ok, out.error);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].currency, "USD");
    assert.equal((calls[0] as { vendorId: string | null }).vendorId, null);
    // Asking again never makes a second entry.
    await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(calls.length, 1);
  });

  it("Part 2: an account in a third currency is refused before anything is sent, in plain words", async () => {
    const line = await seed("Paris hotel", -120);
    await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "ready", glAccountId: "78", taxCodeId: "zr" } });
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(out.ok, false);
    assert.equal(calls.length, 0);
    assert.match(out.error ?? "", /"Loan from EU partner" is in EUR.*Wise USD.*USD.*one foreign currency.*USD or CAD/);
  });

  it("#48: a match QuickBooks refuses stays in To review with the full reason", async () => {
    const line = await seed("HYDRO ONE", -89.4);
    await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: "inv-1" } });
    const { svc } = fake(() => {
      throw new LedgerError("The currency of the bill and the bank account must be the same", "definite", "validation");
    });
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(out.ok, false);
    const doc = await db.txns.findOne({ _id: line.id });
    assert.ok(doc);
    assert.equal(tabOf(toView(doc) as Pick<BankTransaction, "status" | "postingStatus">), "review");
    assert.equal(await db.txns.countDocuments({ _id: line.id, ...TO_REVIEW_FILTER }), 1);
    assert.match(toView(doc).posting?.error ?? "", /currency of the bill/);
  });

  it("#55: a money-in line matched to a customer invoice posts one customer payment, once", async () => {
    const line = await seed("E-TRANSFER ACME LTD", 2520);
    await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: ledgerInvoiceRef({ invoiceId: "201", customerId: "9" }) } });
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id, line.id], userId: "u1" });
    assert.ok(out.ok, out.error);
    await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "customerPayment");
    assert.deepEqual([(calls[0] as { customerId: string }).customerId, (calls[0] as { invoices: { invoiceId: string }[] }).invoices[0].invoiceId, calls[0].currency], ["9", "201", "USD"]);
  });

  it("#55: money in matched to a bill is refused before anything is sent", async () => {
    const line = await seed("REFUND", 50);
    await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: "inv-1" } });
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.equal(out.ok, false);
    assert.equal(calls.length, 0);
    assert.match(out.error ?? "", /customer invoice/);
  });

  it("#56: a deposit with a customer sends the customer, not a vendor", async () => {
    const line = await seed("STRIPE PAYOUT", 300);
    await decide(db, { qbConnectionId: QB, id: line.id, userId: "u1", patch: { status: "ready", glAccountId: "7", taxCodeId: "zr", customerId: "9" } });
    const { svc, calls } = fake();
    const [out] = await postLines(db, svc, { qbConnectionId: QB, ids: [line.id], userId: "u1" });
    assert.ok(out.ok, out.error);
    assert.equal((calls[0] as { customerId?: string }).customerId, "9");
  });
});

describe("#4: export and email the list", () => {
  const line = { date: "2026-12-15", account: "Wise USD", description: "Petro-Canada ()", payee: "Petro-Canada", glAccount: "Fuel", tax: "HST ON", amount: -40.5, currency: "USD", status: "To review" };

  it("rows have the screen's columns, no empty brackets, and a formula-safe CSV", async () => {
    const { bankExportRows, toCsv } = await import("../lib/bankFeeds/export");
    const rows = bankExportRows([line, { ...line, description: "=HYPERLINK(\"x\")" }]);
    assert.deepEqual(rows[0], ["Date", "Account", "Description", "Vendor / Customer", "GL account / Match", "Tax", "Amount", "Currency", "Status"]);
    assert.equal(rows[1][2], "Petro-Canada");
    assert.equal(rows[1][6], "-40.50");
    assert.match(toCsv(rows), /"'=HYPERLINK/);
  });

  it("the Excel file is a valid zip with the sheet inside, amounts as numbers", async () => {
    const { bankExportRows, toXlsx } = await import("../lib/bankFeeds/export");
    const bytes = toXlsx(bankExportRows([line]));
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint32(0, true), 0x04034b50, "starts with a zip entry");
    const end = bytes.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50, "ends with the zip directory");
    assert.equal(view.getUint16(end + 10, true), 5, "five files");
    const text = new TextDecoder().decode(bytes);
    assert.match(text, /<c r="G2"><v>-40.50<\/v><\/c>/);
    assert.match(text, /<t xml:space="preserve">Petro-Canada<\/t>/);
  });

  it("the email attaches the CSV and never reaches Resend in tests", async () => {
    const { bankExportRows, bankListEmail } = await import("../lib/bankFeeds/export");
    const { sendEmail } = await import("../lib/email/send");
    const mail = bankListEmail({ companyName: "Sandbox Co", senderName: "Nikhil", note: "", rows: bankExportRows([line]), total: 1 });
    assert.equal(mail.subject, "1 bank line from Sandbox Co");
    const real = globalThis.fetch;
    let sent: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "fake" }), { status: 200 });
    }) as typeof fetch;
    try {
      const out = await sendEmail({ from: "a@b.co", to: ["c@d.co"], subject: mail.subject, text: mail.text, html: mail.html, attachments: [{ filename: "x.csv", content: Buffer.from(mail.csv).toString("base64") }] }, "test-key");
      assert.ok(out.ok);
    } finally {
      globalThis.fetch = real;
    }
    const attachments = (sent as unknown as { attachments: { filename: string; content: string }[] }).attachments;
    assert.equal(attachments[0].filename, "x.csv");
    assert.match(Buffer.from(attachments[0].content, "base64").toString("utf8"), /Petro-Canada/);
  });
});

describe("#54: AI picks for a real company need both switches", { skip: URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  const REAL = "qb-real-ai";
  before(async () => {
    await resetBankTestDatabase(URL as string);
    await __closeBankDbForTests();
    db = await openTestDb(URL as string);
  });
  after(async () => {
    delete process.env.SUGGESTIONS_AI_REAL_COMPANIES;
    await __closeBankDbForTests();
  });

  it("off by default; on only with the server switch AND the company switch; a sandbox always", async () => {
    const { aiAllowedFor } = await import("../lib/bankFeeds/aiPick");
    const { readFeatures, setFeatures } = await import("../lib/bankFeeds/settings");
    await clearBankTestData(db);
    await db.companyLists.updateOne({ _id: REAL }, { $set: { environment: "production" } }, { upsert: true });
    await db.companyLists.updateOne({ _id: "qb-sandbox-ai" }, { $set: { environment: "sandbox" } }, { upsert: true });
    delete process.env.SUGGESTIONS_AI_REAL_COMPANIES;
    assert.equal((await readFeatures(db, REAL)).aiPicks, false, "off by default");
    assert.equal((await readFeatures(db, REAL)).aiPrefill, true, "the others stay on by default");
    await setFeatures(db, { qbConnectionId: REAL, userId: "u1", features: { aiPicks: true } });
    assert.equal(await aiAllowedFor(db, REAL), false, "the server switch is the kill switch");
    process.env.SUGGESTIONS_AI_REAL_COMPANIES = "true";
    assert.equal(await aiAllowedFor(db, REAL), true);
    await setFeatures(db, { qbConnectionId: REAL, userId: "u1", features: { aiPicks: false } });
    assert.equal(await aiAllowedFor(db, REAL), false, "the company switch decides");
    delete process.env.SUGGESTIONS_AI_REAL_COMPANIES;
    assert.equal(await aiAllowedFor(db, "qb-sandbox-ai"), true);
  });

  it("step 4 offers only accounts that fit the direction", async () => {
    const { accountsForDirection } = await import("../lib/suggestions/aiPick");
    const accts = [
      { id: "1", name: "Sales", type: "Income", description: null },
      { id: "2", name: "Meals", type: "Expense", description: null },
      { id: "3", name: "Due to Shareholders", type: "Other Current Liability", description: null },
      { id: "4", name: "Cost of sales", type: "DIRECTCOSTS", description: null },
    ];
    assert.deepEqual(accountsForDirection(accts, true).map((a) => a.id), ["2", "3", "4"]);
    assert.deepEqual(accountsForDirection(accts, false).map((a) => a.id), ["1", "3"]);
  });
});

describe("23 Dec: Vendor / Customer and GL account / Match (Saurabh's own words)", () => {
  const line = { id: "t1", date: "2026-12-10", amount: 2520, description: "E-TRANSFER ACME", status: "review", customerId: "9" } as unknown as BankTransaction;
  const open = [
    { invoiceId: "201", customerId: "9", customerName: "Acme Ltd", number: "1042", date: "2026-12-08", balance: 2520 },
    { invoiceId: "150", customerId: "9", customerName: "Acme Ltd", number: "0007", date: "2020-03-01", balance: 99 },
    { invoiceId: "202", customerId: "4", customerName: "Bolt Inc", number: "1043", date: "2026-12-01", balance: 2520 },
  ];

  it("a customer picked on money in offers only that customer's open invoices, closest first, none matched elsewhere", async () => {
    const { closedBills, customerInvoicesFor, invoicesLeft, withLedgerInvoices } = await import("../components/v2/bankTransactions/matching");
    const all = withLedgerInvoices([], open);
    assert.deepEqual(customerInvoicesFor(line, all, new Set()).map((c) => c.number), ["1042", "0007"]);
    const other = { id: "t2", status: "matched", matchedInvoiceId: all[0].id, amount: 2520 } as BankTransaction;
    const left = invoicesLeft(all, [other]);
    assert.deepEqual(customerInvoicesFor(line, left, closedBills([], left, new Set())).map((c) => c.number), ["0007"], "an invoice another line pays in full is not offered");
    assert.deepEqual(customerInvoicesFor({ ...line, customerId: undefined } as BankTransaction, all, new Set()), [], "no customer: GL accounts only");
    assert.deepEqual(customerInvoicesFor({ ...line, amount: -2520 } as BankTransaction, all, new Set()), [], "money out: no customer invoices");
  });

  it("money out with a customer as payee: QuickBooks gets the customer; with neither, no payee is sent", () => {
    const base: Posting = { kind: "expense", date: "2026-12-15", amount: 10, memo: "Refund to client", currency: null, bankAccount: { id: "90", isCard: false }, vendorId: null, glAccountId: "7", taxCodeId: null, taxRate: null };
    const withCustomer = buildQbRequest({ ...base, customerId: "9" }, "sx-1-1").request.body as { EntityRef?: unknown };
    assert.deepEqual(withCustomer.EntityRef, { value: "9", type: "Customer" });
    const vendorWins = buildQbRequest({ ...base, vendorId: "56", customerId: "9" }, "sx-1-1").request.body as { EntityRef?: unknown };
    assert.deepEqual(vendorWins.EntityRef, { value: "56", type: "Vendor" });
    assert.equal("EntityRef" in (buildQbRequest(base, "sx-1-1").request.body as object), false, "posting with no vendor or customer still works");
    assert.match(JSON.stringify(buildXeroRequest({ ...base, customerId: "c-9" }, "sx-1-1").request.body), /"ContactID":"c-9"/);
  });
});
