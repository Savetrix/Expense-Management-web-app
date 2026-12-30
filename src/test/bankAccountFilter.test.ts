import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { accountCards, accountKeyOf, readSavedAccount } from "../components/v2/bankTransactions/accountFilter";
import type { BankAccount, BankTransaction } from "../components/v2/bankTransactions/types";

const bank = (id: string, name: string, mask: string, currency: string, currentBalance: number | null): BankAccount => ({ id, institutionName: "Wise", name, mask, currency, currentBalance, lastSyncedAt: null, status: "connected" });
const txn = (id: string, over: Partial<BankTransaction>): BankTransaction => ({ id, date: "2026-12-04", description: "x", accountName: "", amount: -1, status: "review", source: "plaid", ...over });
const bankAccounts = [bank("a1", "USD", "8281", "USD", 1204.5), bank("a2", "CAD", "1111", "CAD", null)];
const txns = [
  txn("1", { accountId: "a1", accountName: "Wise USD ••8281" }),
  txn("2", { accountId: "a1", accountName: "Wise USD ••8281", status: "ready", postingStatus: "posted" }),
  // Renamed at the bank since: still the same account.
  txn("3", { accountId: "a2", accountName: "Wise Old name ••1111" }),
  // A file imported into a connected account.
  txn("4", { accountName: "Wise USD ••8281", source: "csv" }),
  txn("5", { accountName: "Imported file", source: "csv", currency: "EUR" }),
  // A match QuickBooks refused is still to review.
  txn("6", { accountId: "a2", accountName: "Wise CAD ••1111", status: "matched", postingStatus: "failed" }),
];

describe("item 4: one bank account at a time", () => {
  it("one card per account, with its digits, currency, balance and lines left to review", () => {
    const cards = accountCards({ bankAccounts, named: [], chart: [], homeCurrency: "CAD", txns });
    assert.deepEqual(
      cards.map((c) => [c.name, c.mask, c.currency, c.toReview, c.balance]),
      [
        ["Wise USD", "8281", "USD", 2, 1204.5],
        ["Wise CAD", "1111", "CAD", 2, null],
        ["Imported file", null, "EUR", 1, null],
      ],
    );
    const keyOf = accountKeyOf(bankAccounts);
    assert.deepEqual(txns.filter((t) => keyOf(t) === cards[0].key).map((t) => t.id), ["1", "2", "4"]);
    assert.equal(cards.reduce((n, c) => n + c.toReview, 0), 5, "the cards add up to every line to review");
  });
  it("a connected account with no lines still has its card; the server never reads the saved choice", () => {
    assert.deepEqual(accountCards({ bankAccounts, named: [], chart: [], homeCurrency: null, txns: [] }).map((c) => c.toReview), [0, 0]);
    assert.equal(readSavedAccount("qb"), "");
  });
});
