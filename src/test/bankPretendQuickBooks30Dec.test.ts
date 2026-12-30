// Saurabh's fixes of 30 Dec, run against a pretend QuickBooks that follows
// Intuit's documentation (helpers/pretendQuickBooks.ts), with a real MongoDB.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { closedBills, dialogCandidates, invoicesLeft, withLedgerInvoices } from "../components/v2/bankTransactions/matching";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { setNamedMapping } from "../lib/bankFeeds/ledgerMappings";
import { quickbooks } from "../lib/bankFeeds/ledger/quickbooks";
import { parseLedgerBillRef, type LedgerContext } from "../lib/bankFeeds/ledger/types";
import { postLines, type PostingServices } from "../lib/bankFeeds/posting";
import { decide, importCsv, listTransactions } from "../lib/bankFeeds/transactions";

import { BANK_TEST_DATABASE_URL as URL, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";
import { seedSaurabhsCase, startPretendQuickBooks, type PretendQuickBooks } from "./helpers/pretendQuickBooks";

const QB = "qb-30dec";
const USD_BILL = "ledger:501:56";
const ledger: LedgerContext = { provider: "quickbooks", tenantId: "R1", accessToken: "at", environment: "sandbox", shortCode: null };

describe("30 Dec, against a pretend QuickBooks", { skip: URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  let qb: PretendQuickBooks;
  before(async () => {
    await resetBankTestDatabase(URL as string);
    await __closeBankDbForTests();
    db = await openTestDb(URL as string);
  });
  after(async () => {
    delete process.env.QBO_API_BASE;
    await qb?.close();
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    await clearBankTestData(db);
    await qb?.close();
    qb = await startPretendQuickBooks();
    seedSaurabhsCase(qb);
    process.env.QBO_API_BASE = qb.base;
    for (const [label, id] of [["Wise USD", "36"], ["Wise CAD", "35"]]) await setNamedMapping(db, { qbConnectionId: QB, accountLabel: label, ledger: { id, name: label }, userId: "u1" });
  });

  const services = (): PostingServices => ({
    ledger: { ...ledger },
    adapter: quickbooks,
    vendorIds: async () => new Map([["v-celonis", "56"]]),
    taxRates: async () => new Map(),
    bill: async (id) => parseLedgerBillRef(id),
    openInvoices: () => quickbooks.openInvoices!(ledger),
  });
  const line = async (label: string, amount: number, date: string, description = "LINE") => {
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: label, rows: [{ date, description, amount }] });
    const found = (await listTransactions(db, QB)).find((t) => t.accountName === label && t.amount === amount && t.date === date && t.description === description);
    assert.ok(found);
    return found.id;
  };
  const set = async (id: string, patch: Parameters<typeof decide>[1]["patch"]) => {
    const r = await decide(db, { qbConnectionId: QB, id, userId: "u1", patch });
    assert.ok(r.ok, r.ok ? "" : r.error);
  };
  const send = async (...ids: string[]) => postLines(db, services(), { qbConnectionId: QB, ids, userId: "u1" });

  describe("item 2: one invoice, several payments", () => {
    const INV = "ledgerinv:701:60";
    const left = async (exceptId?: string) => invoicesLeft(withLedgerInvoices([], await quickbooks.openInvoices!(ledger)), (await listTransactions(db, QB)) as unknown as BankTransaction[], exceptId);

    it("his three payments: 2,520, 1,000 and 1,000 on the 4,520.00 invoice; the fourth is refused", async () => {
      const a = await line("Wise CAD", 2520, "2026-12-10");
      const b = await line("Wise CAD", 1000, "2026-12-17");
      const c = await line("Wise CAD", 1000, "2026-12-18");
      const d = await line("Wise CAD", 1000, "2026-12-19");
      for (const [id, before, after] of [[a, 4520, 2000], [b, 2000, 1000], [c, 1000, 0]] as const) {
        const [inv] = await left();
        assert.equal(inv.total, before);
        assert.equal(inv.fullTotal, 4520);
        const txn = (await listTransactions(db, QB)).find((t) => t.id === id) as unknown as BankTransaction;
        const closed = closedBills([], [inv], new Set());
        if (before < 4520) assert.deepEqual(dialogCandidates(txn, [inv], closed, "").map((x) => x.number), ["INV2026-007"], "a part-paid invoice is listed without a search");
        assert.deepEqual(dialogCandidates(txn, [inv], closed, "007").map((x) => x.number), ["INV2026-007"]);
        await set(id, { status: "matched", matchedInvoiceId: INV });
        const [r] = await send(id);
        assert.ok(r.ok, r.error);
        assert.equal(qb.tables.Invoice[0].Balance, after);
      }
      assert.deepEqual(await left(), [], "paid in full: gone from the list");
      await set(d, { status: "matched", matchedInvoiceId: INV });
      const [fourth] = await send(d);
      assert.equal(fourth.ok, false);
      assert.match(fourth.error ?? "", /paid already/);
      assert.equal(qb.tables.Payment.length, 3);
      assert.equal(qb.credit, 0, "never more than was owed");
    });

    it("lines matched but not sent yet are taken off what is left, except the line itself", async () => {
      const a = await line("Wise CAD", 2520, "2026-12-10");
      await set(a, { status: "matched", matchedInvoiceId: INV });
      assert.equal((await left())[0].total, 2000);
      assert.equal((await left(a))[0].total, 4520);
      const b = await line("Wise CAD", 2000, "2026-12-17");
      await set(b, { status: "matched", matchedInvoiceId: INV });
      const all = await left();
      assert.equal(all[0].total, 0);
      assert.ok(closedBills([], all, new Set()).has(INV));
    });

    it("four payments sent together, or from two tabs at once, never go over the invoice", async () => {
      const ids: string[] = [];
      for (const day of ["10", "11", "12", "13"]) {
        const id = await line("Wise CAD", 1500, `2026-12-${day}`);
        await set(id, { status: "matched", matchedInvoiceId: INV });
        ids.push(id);
      }
      const answers = (await Promise.all([send(...ids), send(...[...ids].reverse())])).flat();
      assert.ok(answers.some((r) => !r.ok));
      await send(...ids); // whatever was held back by the other tab goes now, up to what is owed
      assert.equal(qb.tables.Payment.length, 3);
      assert.equal(qb.tables.Invoice[0].Balance, 20);
      assert.equal(qb.credit, 0);
    });

    it("a double click pays once", async () => {
      const id = await line("Wise CAD", 1000, "2026-12-17");
      await set(id, { status: "matched", matchedInvoiceId: INV });
      await Promise.all([send(id), send(id)]);
      assert.equal(qb.tables.Payment.length, 1);
      assert.equal(qb.tables.Invoice[0].Balance, 3520);
    });

    it("the last payment's answer is lost: Retry links the payment already made, and other lines wait for it", async () => {
      const a = await line("Wise CAD", 4520, "2026-12-17");
      const b = await line("Wise CAD", 1000, "2026-12-18");
      await set(a, { status: "matched", matchedInvoiceId: INV });
      await set(b, { status: "matched", matchedInvoiceId: INV });
      qb.loseNextAnswer = true;
      assert.equal((await send(a))[0].ok, false);
      assert.equal((await send(b))[0].ok, false);
      const [again] = await send(a);
      assert.ok(again.ok, again.error);
      assert.equal(again.transaction?.posting?.externalId, qb.tables.Payment[0].Id);
      assert.equal(qb.tables.Payment.length, 1);
      assert.equal(qb.credit, 0);
    });

    it("a bill still takes one bank line only", async () => {
      const a = await line("Wise USD", -10.59, "2026-12-04");
      const b = await line("Wise USD", -10.59, "2026-12-05");
      await set(a, { status: "matched", matchedInvoiceId: USD_BILL });
      const r = await decide(db, { qbConnectionId: QB, id: b, userId: "u1", patch: { status: "matched", matchedInvoiceId: USD_BILL } });
      assert.match(r.ok ? "" : r.error, /already matched to another bank line/);
    });
  });

  describe("item 3: several suggested matches at once", () => {
    it("one that fails keeps its own reason; the others are matched, each paid once", async () => {
      const ids: string[] = [];
      for (const [i, account] of ["Wise CAD", "New account", "Wise CAD"].entries()) {
        qb.add("Bill", { Id: `60${i}`, DocNumber: `B-${i}`, VendorRef: { value: "57", name: "Hydro One" }, TxnDate: "2026-12-10", CurrencyRef: { value: "CAD" }, TotalAmt: 50 + i, Balance: 50 + i });
        const id = await line(account, -(50 + i), "2026-12-10");
        await set(id, { status: "matched", matchedInvoiceId: `ledger:60${i}:57` });
        ids.push(id);
      }
      const answers = (await Promise.all([send(...ids), send(...ids)])).flat();
      assert.match(answers.find((r) => r.id === ids[1])?.error ?? "", /Choose which bank account in QuickBooks "New account" posts to/);
      assert.deepEqual(qb.tables.Bill.filter((b) => b.Id !== "501").map((b) => b.Balance), [0, 51, 0]);
      assert.equal(qb.tables.BillPayment.length, 2);
      const lines = await listTransactions(db, QB);
      assert.deepEqual(ids.map((id) => lines.find((t) => t.id === id)?.postingStatus), ["posted", "failed", "posted"]);
    });
  });
});
