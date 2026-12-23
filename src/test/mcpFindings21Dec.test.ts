// 21 Dec: findings from the scripted MCP test on the sandbox (Phase 1, items 1–7).
// Each test reproduces what the tools returned before the fix.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import axios from "axios";

import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { __resetBankDoorForTests } from "../lib/bankFeeds/door";
import { looksLikeTransfer, refreshSuggestions, SCORING_RULES } from "../lib/bankFeeds/suggest";
import { importCsv } from "../lib/bankFeeds/transactions";
import { getBankLine, syncBankAccount } from "../lib/chatbot/bankTools";
import { getMyProfile, listVendors, summarizeSpend } from "../lib/chatbot/tools";
import { listBankLines } from "../lib/chatbot/workTools";
import { pendingForChat } from "../lib/dashboard/pending";
import { BANK_TEST_DB_NAME, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

describe("item 5: transfers are read from the bank text", () => {
  it("own-account transfer wording is a transfer; a client payment through Stripe is not", () => {
    for (const t of ["TRANSFER TO SAVINGS ACCT 4421", "ONLINE TRANSFER FROM CHECKING", "XFER 8812", "From Savings 4421"]) assert.equal(looksLikeTransfer(t), true, t);
    for (const t of ["STRIPE TRANSFER ACME CLIENT PAYMENT", "ONLINE TRANSFER 99812", "UBER *TRIP HELP.UBER.COM", "WEWORK MEMBERSHIP OCT"]) assert.equal(looksLikeTransfer(t), false, t);
  });
});

describe("item 7b: spend never sums a missing currency or a missing total silently", () => {
  const originalGet = axios.get;
  afterEach(() => {
    axios.get = originalGet;
  });

  it("an invoice with no currency takes its vendor's; one with no total is listed, not added", async () => {
    const invoices = [
      { _id: "a", postedStatus: "pending", vendor: { vendorDbId: "v1" }, extractedData: { vendorName: "Office Co", totalAmount: 89.4, invoiceDate: "2026-10-03" } },
      { _id: "b", postedStatus: "failed", extractedData: { vendorName: "Blank", invoiceDate: "2026-11-02" } },
      { _id: "c", postedStatus: "pending", extractedData: { vendorName: "Paid Co", totalAmount: 10, currency: "CAD", invoiceDate: "2026-11-05" } },
      { _id: "d", postedStatus: "failed", createdAt: "2026-11-27T10:00:00Z", extractedData: { vendorName: "Undated" } },
    ];
    axios.get = (async (url: string) => {
      if (url.endsWith("/quickbooks/vendors")) return { data: { data: { vendors: [{ _id: "v1", displayName: "Office Co", currency: "CAD" }] } } };
      return { data: { data: { invoices, pagination: { totalPages: 1 } } } };
    }) as typeof axios.get;

    const result = (await summarizeSpend("t", "qb", { groupBy: "month" })) as { groups: { key: string; totals: { currency: string; total: number; count: number }[] }[]; notCounted?: { count: number; reason: string } };
    const currencies = result.groups.flatMap((g) => g.totals.map((t) => t.currency));
    assert.equal(currencies.includes("Unknown"), false);
    assert.deepEqual(result.groups.find((g) => g.key === "2026-10")?.totals, [{ currency: "CAD", total: 89.4, count: 1 }]);
    assert.deepEqual(result.groups.find((g) => g.key === "2026-11")?.totals, [{ currency: "CAD", total: 10, count: 1 }]);
    assert.equal(result.notCounted?.count, 2);
    // Live test, 21 Dec: a failed copy of an invoice read like the one that was counted. Status and date tell them apart,
    // and the date says whether it is the invoice's own date or the upload date.
    const listed = (result.notCounted as unknown as { invoices: string[] }).invoices;
    assert.ok(listed.some((s) => /failed, invoice date 2026-11-02/.test(s)), listed.join(" | "));
    assert.ok(listed.some((s) => /failed, uploaded 2026-11-27/.test(s)), listed.join(" | "));
  });
});

describe("item 15: vendors name their GL account and tax code", () => {
  const originalGet = axios.get;
  afterEach(() => {
    axios.get = originalGet;
  });

  it("list_vendors adds the GL account and tax code names next to their ids", async () => {
    axios.get = (async (url: string) => {
      if (url.endsWith("/quickbooks/vendors")) return { data: { data: { vendors: [{ _id: "v1", displayName: "Office Co", currency: "CAD", glAccountId: "gl-7", taxCodeId: "tx-3" }] } } };
      if (url.endsWith("/quickbooks/accounts")) return { data: { data: { accounts: [{ _id: "a1", qbAccountId: "gl-7", name: "Office expenses", accountType: "Expense" }] } } };
      if (url.endsWith("/quickbooks/taxcodes")) return { data: { data: { items: [{ _id: "t1", qbTaxCodeId: "tx-3", name: "HST ON", totalRate: 13 }] } } };
      throw new Error(`unexpected ${url}`);
    }) as typeof axios.get;
    const { vendors } = await listVendors("t", "qb", {});
    assert.equal(vendors[0].glAccount, "Office expenses");
    assert.equal(vendors[0].taxCode, "HST ON");
  });
});

// ── on the database ──────────────────────────────────────────────────────

const DB_URL = process.env.BANK_TEST_MONGODB_URI;
const ME = "user-findings";
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME })).toString("base64url")}.s`;
const QB = "qb-findings";

function stubBackend(status = "active") {
  __resetBankDoorForTests();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/qb-connections")) {
      return new Response(JSON.stringify({ success: true, data: { connections: [{ _id: QB, name: "Findings Co", status, role: "accountant" }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

type ListLine = { id: string; description: string; bankText?: string; currency?: string; suggestion: Record<string, unknown> | null; tab?: string };

describe("21 Dec findings, on the database", { skip: DB_URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  const realFetch = globalThis.fetch;
  const saved = { uri: process.env.BANK_MONGODB_URI, name: process.env.BANK_MONGODB_DB, on: process.env.BANK_FEEDS_ENABLED };
  before(async () => {
    process.env.BANK_MONGODB_URI = DB_URL;
    process.env.BANK_MONGODB_DB = BANK_TEST_DB_NAME;
    process.env.BANK_FEEDS_ENABLED = "true";
    await resetBankTestDatabase(DB_URL!);
    db = await openTestDb(DB_URL!);
  });
  after(async () => {
    process.env.BANK_MONGODB_URI = saved.uri;
    process.env.BANK_MONGODB_DB = saved.name;
    process.env.BANK_FEEDS_ENABLED = saved.on;
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    __resetBankDoorForTests();
    await clearBankTestData(db);
    stubBackend();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function seed() {
    // Imported without a currency, as the sandbox's 22 Oct file was.
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Imported file", rows: [
      { date: "2026-10-10", description: "UBER *TRIP HELP.UBER.COM", amount: -22.6 },
      { date: "2026-10-09", description: "UNITED AIRLINES REFUND", amount: 500 },
      { date: "2026-10-05", description: "TRANSFER TO SAVINGS ACCT 4421", amount: -5000 },
      { date: "2026-10-03", description: "GOOGLE *WORKSPACE GSUITE", amount: -12 },
    ], currency: null as unknown as string });
    await db.companyLists.updateOne({ _id: QB }, { $set: { homeCurrency: "CAD" } }, { upsert: true });
    const lines = await db.txns.find({ qbConnectionId: QB }).toArray();
    const by = (d: string) => lines.find((l) => l.description === d)!._id;
    return { uber: by("UBER *TRIP HELP.UBER.COM"), refund: by("UNITED AIRLINES REFUND"), transfer: by("TRANSFER TO SAVINGS ACCT 4421"), google: by("GOOGLE *WORKSPACE GSUITE") };
  }

  const list = async (args: Record<string, unknown> = {}) => ((await listBankLines(TOKEN, QB, args)) as { lines: ListLine[] }).lines;
  const detail = async (id: string) => (await getBankLine(TOKEN, QB, { transactionId: id }, async () => [])) as Record<string, unknown>;

  it("item 1: list and detail give the same suggestion; a line a person already posted has none", async () => {
    const ids = await seed();
    const stored = { kind: "exclude", confidence: "high", reason: "Earlier lines like this were excluded.", step: "history" };
    await db.txns.updateOne({ _id: ids.uber }, { $set: { status: "ready", glAccountId: "gl-1", payee: "Bank of AnyCity", suggestion: stored } });
    await db.txns.updateOne({ _id: ids.google }, { $set: { suggestion: { ...stored, kind: "expense", glAccountId: "gl-2", confidence: "medium", reason: "Earlier Google lines went to Software." } } });
    const rows = await list();
    for (const id of [ids.uber, ids.google]) {
      assert.deepEqual(rows.find((l) => l.id === id)?.suggestion ?? null, (await detail(id)).suggestion ?? null, id);
    }
    assert.equal(rows.find((l) => l.id === ids.uber)?.suggestion ?? null, null);
  });

  it("item 2: the list shows the bank text next to the payee; the reason says it is about the bank text", async () => {
    const ids = await seed();
    await db.txns.updateOne({ _id: ids.google }, { $set: { payee: "Andrew Haberbosch", suggestion: { kind: "expense", glAccountId: "gl-2", confidence: "low", reason: "Similar to GOOGLE *WORKSPACE GSUITE.", step: "similar", rules: SCORING_RULES } } });
    const row = (await list()).find((l) => l.id === ids.google)!;
    assert.equal(row.description, "Andrew Haberbosch");
    assert.equal(row.bankText, "GOOGLE *WORKSPACE GSUITE");
    assert.match(String(row.suggestion?.reason), /bank text/i);
  });

  it("items 3, 4, 5: nothing to suggest is null, money in is never an expense, a transfer is a transfer", async () => {
    const ids = await seed();
    await refreshSuggestions(db, QB);
    const rows = await list();
    const s = (id: string) => rows.find((l) => l.id === id)?.suggestion ?? null;
    assert.equal(s(ids.google), null, "a new payee with nothing learned has no suggestion");
    assert.notEqual(s(ids.refund)?.kind, "expense", "money in");
    assert.equal(s(ids.transfer)?.kind, "transfer");
    assert.equal((await detail(ids.transfer)).suggestion && ((await detail(ids.transfer)).suggestion as Record<string, unknown>).kind, "transfer");
  });

  it("item 6: entries in the books that were never checked are null with a note, not an empty list", async () => {
    const ids = await seed();
    const line = await detail(ids.uber);
    assert.equal(line.entriesAlreadyInBooks, null);
    assert.match(String(line.entriesNote), /not been checked|couldn't be checked|needs reconnecting/i);
  });

  it("item 7a: a line imported without a currency shows its account's currency", async () => {
    const ids = await seed();
    assert.equal((await list()).find((l) => l.id === ids.uber)?.currency, "CAD");
    assert.equal((await detail(ids.uber)).currency, "CAD");
  });

  // ── Phase 2 ──

  it("item 8: Sync now on a bank that needs its sign-in says so, without asking the bank", async () => {
    await db.items.insertOne({ _id: "item-r", qbConnectionId: QB, institutionName: "Capital One", status: "login_required", removedAt: null, syncLeaseUntil: null, lastSyncedAt: null, historicalUpdateComplete: true } as never);
    await db.accounts.insertOne({ _id: "acc-r", qbConnectionId: QB, itemId: "item-r", plaidAccountId: "p-r", name: "Plaid Checking", mask: "0000", type: "depository", subtype: "checking", currency: "usd", removedAt: null } as never);
    const r = (await syncBankAccount(TOKEN, QB, { accountName: "Plaid Checking" })) as Record<string, unknown>;
    assert.equal(r.success, false);
    assert.match(String(r.message), /sign-in again/);
  });

  it("item 9: a company that needs reconnecting says so for bills; a line not checked for bills says why", async () => {
    const ids = await seed();
    stubBackend("reconnect_required");
    const out = await detail(ids.uber);
    assert.equal(out.billsItMayPay, null);
    assert.match(String(out.billsNote), /needs reconnecting/);
    assert.doesNotMatch(String(out.billsNote), /just now/);
    const moneyIn = await detail(ids.refund);
    assert.equal(moneyIn.billsItMayPay, null);
    // Money in pays a customer invoice, not a bill (#55, 21 Dec).
    assert.match(String(moneyIn.billsNote), /customer invoice/i);
    await db.txns.updateOne({ _id: ids.google }, { $set: { status: "ready", glAccountId: "gl-1" } });
    assert.match(String((await detail(ids.google)).billsNote), /still to review/i);
  });

  it("item 13: a paid plan shows no trial date; a trial does", async () => {
    const originalGet = axios.get;
    const plan = { planName: "Enterprise", status: "active", trialEndsAt: "2026-08-04T00:00:00.000Z" };
    axios.get = (async (url: string) => (url.endsWith("/subscription") ? { data: { data: plan } } : { data: { data: { members: [] } } })) as typeof axios.get;
    try {
      const paid = (await getMyProfile(TOKEN, QB)) as { plan: Record<string, unknown> };
      assert.equal("trialEndsAt" in paid.plan, false);
      Object.assign(plan, { planName: "Trial", status: "trialing" });
      const trial = (await getMyProfile(TOKEN, QB)) as { plan: Record<string, unknown> };
      assert.equal(trial.plan.trialEndsAt, "2026-08-04T00:00:00.000Z");
    } finally {
      axios.get = originalGet;
    }
  });

  it("item 15: a bank line names its tax code", async () => {
    const ids = await seed();
    await db.txns.updateOne({ _id: ids.google }, { $set: { taxCodeId: "tx-3" } });
    const originalGet = axios.get;
    axios.get = (async (url: string) => {
      if (url.endsWith("/quickbooks/taxcodes")) return { data: { data: { items: [{ _id: "t1", qbTaxCodeId: "tx-3", name: "HST ON", totalRate: 13 }] } } };
      throw new Error(`unexpected ${url}`);
    }) as typeof axios.get;
    try {
      assert.equal((await detail(ids.google)).taxCode, "HST ON");
    } finally {
      axios.get = originalGet;
    }
  });

  it("item 17: a search with no tab looks in every tab and says so", async () => {
    const ids = await seed();
    await db.txns.updateOne({ _id: ids.uber }, { $set: { status: "excluded" } });
    const out = (await listBankLines(TOKEN, QB, { search: "uber" })) as { lines: ListLine[]; searched?: string };
    assert.deepEqual(out.lines.map((l) => l.id), [ids.uber]);
    assert.match(String(out.searched), /every tab/);
    // Without a search, the default stays To review.
    const plain = (await listBankLines(TOKEN, QB, {})) as { lines: ListLine[]; searched?: string };
    assert.equal(plain.lines.some((l) => l.id === ids.uber), false);
  });

  it("item 4 (Phase 4): a stored expense suggestion with no GL account, vendor or payee is no suggestion", async () => {
    const ids = await seed();
    await db.txns.updateOne({ _id: ids.google }, { $set: { payee: "A. Person", suggestion: { kind: "expense", confidence: "low", reason: "Similar to GOOGLE *WORKSPACE GSUITE.", step: "similar" } } });
    assert.equal((await list()).find((l) => l.id === ids.google)?.suggestion ?? null, null);
    assert.equal((await detail(ids.google)).suggestion ?? null, null);
  });

  it("live test: lines scored under older rules are scored again before the list is read", async () => {
    const ids = await seed();
    await db.txns.updateOne({ _id: ids.transfer }, { $set: { suggestion: { kind: null, confidence: "low", reason: "New payee.", step: "history", rules: 3 } } });
    const row = (await list()).find((l) => l.id === ids.transfer);
    assert.equal(row?.suggestion?.kind, "transfer");
  });

  it("live test: when a line's currency can't be known, the list says why", async () => {
    await seed();
    await db.companyLists.updateOne({ _id: QB }, { $unset: { homeCurrency: "" } });
    const out = (await listBankLines(TOKEN, QB, {})) as { lines: ListLine[]; currencyNote?: string };
    assert.equal(out.lines[0].currency ?? null, null);
    assert.match(String(out.currencyNote), /Imported file/);
  });

  it("live retest: while the company needs reconnecting, the bank line list says its data may be out of date", async () => {
    await seed();
    assert.equal(((await listBankLines(TOKEN, QB, {})) as { staleNote?: string }).staleNote, undefined);
    stubBackend("reconnect_required");
    const out = (await listBankLines(TOKEN, QB, {})) as { staleNote?: string };
    assert.match(String(out.staleNote), /Findings Co needs reconnecting.*out of date/);
  });

  it("live retest: the pending summary warns when the company needs reconnecting and when a currency is unknown", async () => {
    await seed();
    await db.companyLists.updateOne({ _id: QB }, { $unset: { homeCurrency: "" } });
    stubBackend("reconnect_required");
    const out = (await pendingForChat(TOKEN, QB)) as { items: { newest: { currency: string | null }[] }[]; staleNote?: string; currencyNote?: string };
    assert.ok(out.items.some((i) => i.newest.some((n) => n.currency === null)), "a line with no currency is listed");
    assert.match(String(out.staleNote), /needs reconnecting.*out of date/);
    assert.match(String(out.currencyNote), /currency/);
  });
});
