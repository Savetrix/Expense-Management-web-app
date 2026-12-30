// Saurabh's fixes of 30 Dec, run against a pretend QuickBooks that follows
// Intuit's documentation (helpers/pretendQuickBooks.ts), with a real MongoDB.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { closedBills, dialogCandidates, invoicesLeft, withLedgerInvoices } from "../components/v2/bankTransactions/matching";
import { tabOf } from "../components/v2/bankTransactions/listView";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { clearMappingErrors, setNamedMapping } from "../lib/bankFeeds/ledgerMappings";
import { quickbooks } from "../lib/bankFeeds/ledger/quickbooks";
import { parseLedgerBillRef, type LedgerContext } from "../lib/bankFeeds/ledger/types";
import { postLines, type PostingServices } from "../lib/bankFeeds/posting";
import { refreshSuggestions } from "../lib/bankFeeds/suggest";
import { decide, importCsv, listTransactions, TO_REVIEW_FILTER } from "../lib/bankFeeds/transactions";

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

  describe("item 6: the old error goes once the account is mapped", () => {
    const view = async (id: string) => (await listTransactions(db, QB)).find((t) => t.id === id) as unknown as BankTransaction;
    const map = async (label: string, id: string) => {
      await setNamedMapping(db, { qbConnectionId: QB, accountLabel: label, ledger: { id, name: label }, userId: "u1" });
      const cleared = await clearMappingErrors(db, { qbConnectionId: QB, saved: { label }, userId: "u1" });
      await refreshSuggestions(db, QB);
      return cleared;
    };

    it("his Make line: refused, undone, mapped: no error, a suggestion again, nothing sent by itself", async () => {
      const id = await line("New CAD", -20, "2026-11-04", "MAKE.COM");
      const other = await line("Another account", -20, "2026-11-04", "MAKE.COM");
      for (const x of [id, other]) {
        await set(x, { status: "ready", glAccountId: "7" });
        assert.match((await send(x))[0].error ?? "", /Choose which bank account in QuickBooks/);
      }
      assert.equal(await map("New CAD", "35"), 1);
      const ready = await view(id);
      assert.equal(ready.postingStatus, undefined);
      assert.equal(ready.status, "ready", "his choice stays; he presses the button");
      assert.equal((await view(other)).postingStatus, "failed", "another account's line keeps its error");
      assert.equal(qb.writes.length, 0);
      const [r] = await send(id);
      assert.ok(r.ok, r.error);
      assert.equal(qb.tables.Purchase.length, 1);
    });

    it("a refused match stays in To review after the mapping, with its match, until it is sent", async () => {
      qb.add("Bill", { Id: "610", DocNumber: "B-1", VendorRef: { value: "57", name: "Hydro One" }, TxnDate: "2026-12-10", CurrencyRef: { value: "CAD" }, TotalAmt: 50, Balance: 50 });
      const id = await line("New CAD", -50, "2026-12-10");
      await set(id, { status: "matched", matchedInvoiceId: "ledger:610:57" });
      await send(id);
      assert.equal(tabOf(await view(id)), "review");
      await map("New CAD", "35");
      const after = await view(id);
      assert.equal(after.postingStatus, undefined);
      assert.equal(after.matchedInvoiceId, "ledger:610:57");
      assert.equal(tabOf(after), "review");
      assert.equal(await db.txns.countDocuments({ _id: id, ...TO_REVIEW_FILTER }), 1, "the server's To review agrees");
      assert.ok((await send(id))[0].ok);
      assert.equal(tabOf(await view(id)), "matched");
    });

    it("an account mapped earlier: the error goes when the page opens; an unclear send keeps its state and key", async () => {
      const id = await line("New CAD", -20, "2026-11-04");
      await set(id, { status: "ready", glAccountId: "7" });
      await send(id);
      await setNamedMapping(db, { qbConnectionId: QB, accountLabel: "New CAD", ledger: { id: "35", name: "Wise CAD" }, userId: "u1" });
      const lost = await line("Wise CAD", -30, "2026-11-05");
      await set(lost, { status: "ready", glAccountId: "7" });
      qb.loseNextAnswer = true;
      await send(lost);
      assert.equal(await clearMappingErrors(db, { qbConnectionId: QB, userId: "u1" }), 1);
      assert.equal((await view(id)).postingStatus, undefined);
      await set(lost, { status: "review" });
      await refreshSuggestions(db, QB);
      assert.equal((await view(lost)).postingStatus, "failed");
      await set(lost, { status: "ready", glAccountId: "7" });
      assert.ok((await send(lost))[0].ok);
      assert.equal(qb.tables.Purchase.length, 1, "the entry already made is linked, not made again");
    });

    it("a refused line put back in To review is scored again, one from before this release too", async () => {
      const id = await line("Wise CAD", -20, "2026-11-04", "HEYGEN");
      await set(id, { status: "ready", glAccountId: "7" });
      qb.refuseWith = "Something is wrong.";
      await send(id);
      await set(id, { status: "review", glAccountId: null });
      assert.equal((await view(id)).postingStatus, undefined);
      // As the old release left it.
      await db.txns.updateOne({ _id: id }, { $set: { postingStatus: "failed", suggestion: null } });
      await refreshSuggestions(db, QB);
      const healed = await view(id);
      assert.equal(healed.postingStatus, undefined);
      assert.ok(healed.suggestion);
    });

    it("Match and Post pressed on the same line, from two places: one charge in the books", async () => {
      qb.add("Bill", { Id: "611", DocNumber: "B-2", VendorRef: { value: "57", name: "Hydro One" }, TxnDate: "2026-12-10", CurrencyRef: { value: "CAD" }, TotalAmt: 70, Balance: 70 });
      const id = await line("Wise CAD", -70, "2026-12-10");
      const { version } = await view(id);
      const press = async (patch: Parameters<typeof decide>[1]["patch"], expectedVersion?: number) => {
        const r = await decide(db, { qbConnectionId: QB, id, userId: "u1", patch, expectedVersion });
        if (r.ok) await send(id);
        return r.ok;
      };
      const match = { status: "matched" as const, matchedInvoiceId: "ledger:611:57" };
      const post = { status: "ready" as const, glAccountId: "7" };
      const pressed = await Promise.all([press(match, version), press(post, version)]);
      assert.equal(pressed.filter(Boolean).length, 1, "the second one is refused: the line changed");
      // "Match all" and "Post selected" send no version: the line's own state still stops the second.
      const second = await line("Wise CAD", -71, "2026-12-10");
      qb.add("Bill", { Id: "612", DocNumber: "B-3", VendorRef: { value: "57", name: "Hydro One" }, TxnDate: "2026-12-10", CurrencyRef: { value: "CAD" }, TotalAmt: 71, Balance: 71 });
      await Promise.all(
        [{ status: "matched" as const, matchedInvoiceId: "ledger:612:57" }, post].map(async (patch) => {
          const r = await decide(db, { qbConnectionId: QB, id: second, userId: "u1", patch });
          if (r.ok) await send(second);
        }),
      );
      assert.equal((qb.tables.BillPayment?.length ?? 0) + (qb.tables.Purchase?.length ?? 0), 2, "one entry for each of the two lines");
    });
  });

  const last = () => qb.writes[qb.writes.length - 1];

  describe("item 1: an entry in a foreign currency carries its exchange rate", () => {
    it("a USD bill is paid from the USD account, on its date's rate, once", async () => {
      const id = await line("Wise USD", -10.59, "2026-12-04", "MAKE.COM");
      await set(id, { status: "matched", matchedInvoiceId: USD_BILL });
      const answers = await Promise.all([send(id), send(id)]); // a double click
      assert.equal(answers.flat().filter((r) => r.ok).length, 1);
      assert.equal(qb.writes.length, 1);
      assert.deepEqual(last().body.CurrencyRef, { value: "USD" });
      assert.equal(last().body.ExchangeRate, 1.421282);
      assert.equal(qb.tables.Bill[0].Balance, 0, "the bill is fully paid");
      assert.equal(qb.tables.BillPayment[0].HomeTotalAmt, 15.05, "10.59 USD is 15.05 CAD, not 7.45 and not 10.59");
      assert.equal(qb.credit, 0);
    });

    it("every kind of entry that names a currency carries the rate; a transfer can't", async () => {
      await setNamedMapping(db, { qbConnectionId: QB, accountLabel: "USD Visa", ledger: { id: "41", name: "USD Visa" }, userId: "u1" });
      await setNamedMapping(db, { qbConnectionId: QB, accountLabel: "USD Savings", ledger: { id: "42", name: "USD Savings" }, userId: "u1" });
      qb.add("Customer", { Id: "61", DisplayName: "US Client", CurrencyRef: { value: "USD" }, Active: true });
      qb.add("Invoice", { Id: "702", DocNumber: "US-1", CustomerRef: { value: "61", name: "US Client" }, TxnDate: "2026-12-01", CurrencyRef: { value: "USD" }, TotalAmt: 50, Balance: 50 });
      const cases: [string, number, Parameters<typeof decide>[1]["patch"], string][] = [
        ["Wise USD", -32.77, { status: "ready", glAccountId: "7" }, "Purchase"],
        ["Wise USD", 20, { status: "ready", glAccountId: "8" }, "Deposit"],
        ["USD Visa", 5, { status: "ready", glAccountId: "7" }, "Purchase"],
        ["Wise USD", 50, { status: "matched", matchedInvoiceId: "ledgerinv:702:61" }, "Payment"],
        ["Wise USD", -10.59, { status: "matched", matchedInvoiceId: USD_BILL }, "BillPayment"],
        ["Wise USD", -7, { status: "transfer", transferLabel: "USD Savings" }, "Transfer"],
      ];
      for (const [label, amount, patch, entity] of cases) {
        const id = await line(label, amount, "2026-12-04", `${entity} ${amount}`);
        await set(id, patch);
        const [r] = await send(id);
        assert.equal(r.error, undefined, entity);
        assert.equal(last().entity, entity);
        assert.equal(last().body.ExchangeRate, entity === "Transfer" ? undefined : 1.421282, entity);
      }
    });

    it("no rate for that day: nothing is sent, and the line says so in plain words", async () => {
      qb.rates.clear();
      const id = await line("Wise USD", -10.59, "2026-12-04");
      await set(id, { status: "matched", matchedInvoiceId: USD_BILL });
      const [r] = await send(id);
      assert.equal(r.ok, false);
      assert.match(r.error ?? "", /QuickBooks has no exchange rate from USD to CAD for 2026-12-04, so nothing was sent/);
      assert.equal(qb.writes.length, 0);
      // The rate is added in QuickBooks, then Retry.
      qb.rates.set("USD:2026-12-04", 1.42);
      const [again] = await send(id);
      assert.ok(again.ok, again.error);
      assert.equal(qb.writes.length, 1);
      assert.equal(last().body.ExchangeRate, 1.42);
    });

    it("a home-currency entry goes out exactly as before, and no rate is asked for", async () => {
      const id = await line("Wise CAD", -12.5, "2026-12-04", "COFFEE");
      await set(id, { status: "ready", glAccountId: "7" });
      const [r] = await send(id);
      assert.ok(r.ok, r.error);
      assert.deepEqual(last().body, {
        PaymentType: "Cash",
        AccountRef: { value: "35" },
        CurrencyRef: { value: "CAD" },
        TxnDate: "2026-12-04",
        PrivateNote: "COFFEE",
        Line: [{ DetailType: "AccountBasedExpenseLineDetail", Amount: 12.5, Description: "COFFEE", AccountBasedExpenseLineDetail: { AccountRef: { value: "7" } } }],
      });
      assert.deepEqual(qb.rateReads, []);
    });

    it("Retry after a refusal pays with a new key; Retry after a lost answer uses the same key and pays once", async () => {
      const id = await line("Wise USD", -10.59, "2026-12-04");
      await set(id, { status: "matched", matchedInvoiceId: USD_BILL });
      qb.refuseWith = "Something is wrong.";
      assert.equal((await send(id))[0].ok, false);
      qb.refuseWith = null;
      qb.loseNextAnswer = true;
      assert.equal((await send(id))[0].ok, false, "the payment was made, but the answer was lost");
      const [r] = await send(id);
      assert.ok(r.ok, r.error);
      assert.deepEqual(qb.writes.map((w) => [w.requestId?.slice(-2), w.replayed]), [["-1", false], ["-2", false], ["-2", true]]);
      assert.equal(qb.tables.BillPayment.length, 1);
      assert.equal(qb.tables.Bill.length, 1, "Retry never posts the bill again");
      assert.equal(qb.credit, 0);
    });
  });
});
