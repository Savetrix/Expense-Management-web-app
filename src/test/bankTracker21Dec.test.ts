// 21 Dec: the Bank screen items Saurabh showed on the call (tracker numbers in
// each test name). Each test reproduces what he saw before the fix.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { tabOf } from "../components/v2/bankTransactions/listView";
import { payWords } from "../components/v2/bankTransactions/matching";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { tidyBankText } from "../lib/bankText";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { setNamedMapping } from "../lib/bankFeeds/ledgerMappings";
import { buildQbRequest, qbFaultText } from "../lib/bankFeeds/ledger/quickbooks";
import { LedgerError, type LedgerAccount, type LedgerAdapter, type Posting } from "../lib/bankFeeds/ledger/types";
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

describe("#3: the match button says it pays the bill", () => {
  it("names the bill and the accounting software", () => {
    assert.deepEqual(payWords({ number: "0000499102", vendor: "Hydro One" }, "QuickBooks", true), {
      label: "Pay bill",
      title: "Records this payment against bill #0000499102 in QuickBooks",
    });
    assert.equal(payWords({ number: "", vendor: "Hydro One" }, "Xero", false).label, "Match");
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
});
