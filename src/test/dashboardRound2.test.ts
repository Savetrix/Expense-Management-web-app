// 30 Nov, round 2 (Saurabh's call): the attention rows list the real items,
// the charts read only data ScanTrix keeps, and a failed scan's raw error (with
// part of a key) never reaches the screen. Bank lines live in the local test
// replica set (BANK_TEST_MONGODB_URI), like the other bank tests.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { importCsv } from "../lib/bankFeeds/transactions";
import { orderCards } from "../lib/dashboard/cards";
import { bankWeeks, computeCharts, filledInLines, invoiceSpend, mondayOf, spendByAccount } from "../lib/dashboard/charts";
import { computePending, type ListedInvoice } from "../lib/dashboard/pending";
import { getInvoiceFailureReason, translateInvoiceReason } from "../lib/invoiceDisplay";
import { BANK_TEST_DB_NAME, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

const QB = "qb-r2-a";
const OTHER = "qb-r2-b";
const NOW = new Date("2026-11-30T12:00:00Z");

// ── raw errors ───────────────────────────────────────────────────────────

describe("Invoices never show a raw error or any part of a key", () => {
  const RAW = "Pipeline failed: 401 Incorrect API key provided: sk-proj-Ab12****************************wxYZ";

  it("the reader's 401 becomes a plain message, on the list and on the invoice", () => {
    const t = translateInvoiceReason(RAW);
    assert.equal(t?.message, "Couldn't read this invoice. Try again, or contact support.");
    const listed = getInvoiceFailureReason({ postedStatus: "failed", statusHistory: [{ reason: RAW }] });
    assert.equal(listed, "Couldn't read this invoice. Try again, or contact support.");
    assert.ok(!listed.includes("sk-") && !/api key/i.test(listed));
  });

  it("other service and network errors are hidden too; a person's own reason is kept", () => {
    for (const raw of ["Request failed with status code 503", "connect ECONNREFUSED 10.0.0.1:443", "OpenAI quota exceeded", "Unauthorized"]) {
      assert.notEqual(translateInvoiceReason(raw)?.message, raw, raw);
    }
    assert.equal(translateInvoiceReason("Duplicate of invoice #1042")?.message, "Duplicate of invoice #1042");
    assert.equal(translateInvoiceReason("Rejected by user")?.message, "Rejected by user");
  });

  it("names the cause of a QuickBooks 6000 from its detail, not always currency", () => {
    const tax = translateInvoiceReason("QuickBooks posting failed: Business Validation Error: All items need a tax rate. (code: 6000)");
    assert.match(tax?.message ?? "", /no tax code/);
    const cur = translateInvoiceReason("Business Validation Error: The currency of the transaction (USD) doesn't match the vendor's (CAD). (code: 6000)");
    assert.match(cur?.message ?? "", /currency doesn't match/);
    const other = translateInvoiceReason("Business Validation Error: Something else (code: 6000)");
    assert.match(other?.message ?? "", /refused this bill/);
  });
});

// ── rows ─────────────────────────────────────────────────────────────────

describe("Needs your attention rows", () => {
  const card = (key: "invoices" | "bank", count: number | null) => ({ key, count, error: count === null ? "x" : null, href: "/", items: [] });

  it("a feature with nothing waiting has no row; nothing anywhere = no rows (the screen shows All clear)", () => {
    assert.deepEqual(orderCards([card("invoices", 0), card("bank", 4)]).map((c) => c.key), ["bank"]);
    assert.deepEqual(orderCards([card("invoices", 0), card("bank", 0)]), []);
    assert.deepEqual(orderCards([card("invoices", null)]).map((c) => c.key), ["invoices"], "a row that couldn't load still shows, with Try again");
  });
});

// ── charts: pure parts ───────────────────────────────────────────────────

describe("Dashboard charts: how amounts are read", () => {
  it("weeks start on Monday, by calendar day", () => {
    assert.equal(mondayOf("2026-11-30"), "2026-11-30"); // a Monday
    assert.equal(mondayOf("2026-11-29"), "2026-11-23"); // Sunday belongs to the week before
    assert.equal(mondayOf("2026-12-03"), "2026-11-30");
  });

  it("an invoice's spend is its lines and extra charges, less discounts, by GL account, before tax", () => {
    const inv: ListedInvoice = {
      postedStatus: "auto",
      extractedData: {
        invoiceDate: "2026-11-12",
        currency: "CAD",
        glAccountId: "60",
        totalAmount: 999, // includes tax: not used
        lineItems: [{ amount: 100, glAccountId: "61" }, { amount: 50 }],
        extraCharges: [{ amount: 10, glAccountId: "62" }],
        discounts: [{ amount: 5 }],
      },
    };
    assert.deepEqual(
      invoiceSpend(inv).map((l) => [l.accountId, l.amount, l.month, l.currency]),
      [["61", 100, "2026-11", "CAD"], ["60", 50, "2026-11", "CAD"], ["62", 10, "2026-11", "CAD"], ["60", -5, "2026-11", "CAD"]],
    );
  });
});

// ── on the database ──────────────────────────────────────────────────────

const DB_URL = process.env.BANK_TEST_MONGODB_URI;

describe("Dashboard rows and charts, on the database", { skip: DB_URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  const realFetch = globalThis.fetch;
  before(async () => {
    await resetBankTestDatabase(DB_URL!);
    db = await openTestDb(DB_URL!);
  });
  after(async () => {
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    await clearBankTestData(db);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function seed(qb: string, rows: { date: string; amount: number; description: string }[]) {
    await importCsv(db, { qbConnectionId: qb, userId: "u1", accountLabel: "Chequing", rows, currency: "CAD" });
    return (await db.txns.find({ qbConnectionId: qb }).sort({ date: 1 }).toArray()).map((t) => t._id);
  }

  it("bank lines by week: done vs still to review, last 8 weeks only, this company only", async () => {
    const ids = await seed(QB, [
      { date: "2026-11-30", amount: -10, description: "A" },
      { date: "2026-11-24", amount: -20, description: "B" },
      { date: "2026-11-25", amount: -30, description: "C" },
      { date: "2026-10-01", amount: -40, description: "OLD" }, // before the 8 weeks
    ]);
    await seed(OTHER, [{ date: "2026-11-30", amount: -1, description: "OTHER CO" }]);
    await db.txns.updateOne({ _id: ids[1] }, { $set: { status: "ready", postingStatus: "posted" } });
    await db.txns.updateOne({ _id: ids[2] }, { $set: { status: "excluded" } });
    const weeks = await bankWeeks(db, QB, NOW);
    assert.equal(weeks.length, 8);
    assert.equal(weeks[0].weekStart, "2026-10-12");
    assert.deepEqual(weeks.at(-1), { weekStart: "2026-11-30", done: 0, toReview: 1 });
    assert.deepEqual(weeks.at(-2), { weekStart: "2026-11-23", done: 2, toReview: 0 });
    assert.equal(weeks.reduce((n, w) => n + w.done + w.toReview, 0), 3, "the October line and the other company's line are left out");
  });

  it("spend by GL account: posted invoices + coded money-out bank lines, latest month with spend, one currency, names from the saved chart", async () => {
    const ids = await seed(QB, [
      { date: "2026-10-05", amount: -200, description: "RENT" },
      { date: "2026-10-06", amount: -35, description: "COFFEE" },
      { date: "2026-10-07", amount: -999, description: "NOT CODED" },
      { date: "2026-10-08", amount: 500, description: "DEPOSIT" },
    ]);
    await db.txns.updateOne({ _id: ids[0] }, { $set: { status: "ready", postingStatus: "posted", glAccountId: "60", posting: { kind: "expense" } } as Record<string, unknown> });
    await db.txns.updateOne({ _id: ids[1] }, { $set: { status: "ready", glAccountId: "61" } });
    await db.txns.updateOne({ _id: ids[3] }, { $set: { status: "ready", glAccountId: "40" } });
    await db.companyLists.updateOne({ _id: QB }, { $set: { chart: [{ id: "60", name: "Rent", kind: "expense", type: "Expense", currency: null, parentId: null }, { id: "61", name: "Meals", kind: "expense", type: "Expense", currency: null, parentId: null }] } }, { upsert: true });
    const invoices: ListedInvoice[] = [
      { postedStatus: "manual", extractedData: { invoiceDate: "2026-10-20", currency: "CAD", lineItems: [{ amount: 100, glAccountId: "60" }] } },
      { postedStatus: "pending", extractedData: { invoiceDate: "2026-10-21", currency: "CAD", lineItems: [{ amount: 7777, glAccountId: "60" }] } }, // not posted
      { postedStatus: "auto", extractedData: { invoiceDate: "2026-10-22", currency: "USD", lineItems: [{ amount: 5, glAccountId: "61" }] } },
    ];
    const spend = await spendByAccount(db, QB, invoices, NOW);
    assert.equal(spend.month, "2026-10", "nothing in November, so the latest month with spend");
    assert.equal(spend.currency, "CAD");
    assert.deepEqual(spend.accounts, [{ id: "60", name: "Rent", amount: 300 }, { id: "61", name: "Meals", amount: 35 }]);
    assert.equal(spend.total, 335);
    assert.equal(spend.otherCurrencyLines, 1);
  });

  it("filled in by ScanTrix: counts posted lines that kept ScanTrix's account", async () => {
    const ids = await seed(QB, [1, 2, 3, 4].map((i) => ({ date: `2026-11-0${i}`, amount: -i, description: `S${i}` })));
    const filled = { autoCoded: true, glAccountId: "60" };
    await db.txns.updateOne({ _id: ids[0] }, { $set: { suggestion: filled, glAccountId: "60", status: "ready", postingStatus: "posted" } });
    await db.txns.updateOne({ _id: ids[1] }, { $set: { suggestion: filled, glAccountId: "61", status: "ready", postingStatus: "posted" } });
    await db.txns.updateOne({ _id: ids[2] }, { $set: { suggestion: filled, glAccountId: "60", status: "review" } }); // not posted yet
    await db.txns.updateOne({ _id: ids[3] }, { $set: { suggestion: { autoCoded: false, glAccountId: "60" }, glAccountId: "60", status: "ready", postingStatus: "posted" } });
    assert.deepEqual(await filledInLines(db, QB), { posted: 2, unchanged: 1 });
  });

  it("a contributor sees no spend chart; with bank feeds off, no bank charts", async () => {
    const invoices = async () => [];
    const contributor = await computeCharts({ db, connection: { id: QB, role: "contributor", pageAccess: null }, bankFeedsOn: true, invoices, now: NOW });
    assert.equal(contributor.spend, null);
    const off = await computeCharts({ db, connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: false, invoices, now: NOW });
    assert.equal(off.bankWeeks, null);
    assert.equal(off.filledIn, null);
    assert.notEqual(off.spend, null);
  });

  it("each row lists its newest items with a link; reimbursements are only the ones sent to this person", async () => {
    await seed(QB, [
      { date: "2026-11-20", amount: -12.5, description: "UBER TRIP" },
      { date: "2026-11-28", amount: 300, description: "CLIENT PAYMENT" },
    ]);
    const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith("/invoices"))
        return ok({
          invoices: [
            { _id: "i1", postedStatus: "pending", createdAt: "2026-11-13", extractedData: { vendorName: "SparkFun", totalAmount: 89.4, currency: "CAD", invoiceNumber: "SAMPLE-001" } },
            { _id: "i2", postedStatus: "pending", createdAt: "2026-10-25", extractedData: { vendorName: "Staples", totalAmount: 0.47, currency: "CAD" } },
            { _id: "i3", postedStatus: "auto", createdAt: "2026-11-01", extractedData: { vendorName: "Posted Co" } },
          ],
          pagination: { totalPages: 1 },
        });
      if (url.pathname.endsWith("/expense-claims/summary")) return ok({ assignedToMe: 1 });
      if (url.pathname.endsWith("/expense-claims"))
        return ok({
          claims: [
            { id: "c1", status: "awaiting_review", approver: { userId: "me" }, claimant: { name: "Priya" }, total: 240, currency: "CAD", receipts: [{}, {}], createdAt: "2026-11-27" },
            { id: "c2", status: "awaiting_review", approver: { userId: "someone-else" }, claimant: { name: "Not mine" }, total: 1 },
          ],
        });
      if (url.pathname.endsWith("/mileage/journeys")) return ok({ journeys: [] });
      if (url.pathname.endsWith("/month-end/prepayments")) return ok({ prepayments: [{ _id: "p1", displayStatus: "review", vendorName: "Adobe", total: 1200, currency: "CAD", months: 12 }, { _id: "p2", displayStatus: "active" }] });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const { cards } = await computePending({ db, accessToken: "t", connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: true, userId: "me" });
    const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
    assert.deepEqual(byKey.invoices.items.map((i) => [i.title, i.amount, i.ref, i.href]), [
      ["SparkFun", 89.4, "#SAMPLE-001", "/invoices/i1/review"],
      ["Staples", 0.47, null, "/invoices/i2/review"],
    ]);
    assert.deepEqual(byKey.bank.items.map((i) => [i.title, i.amount]), [["CLIENT PAYMENT", 300], ["UBER TRIP", -12.5]], "newest first; money out keeps its minus sign");
    assert.deepEqual(byKey.reimbursements.items.map((i) => [i.title, i.ref, i.amount]), [["Priya", "2 receipts", 240]]);
    assert.equal(byKey.monthEnd.count, 1);
    assert.deepEqual(byKey.monthEnd.items.map((i) => [i.title, i.ref]), [["Adobe", "12 months"]]);
  });
});
