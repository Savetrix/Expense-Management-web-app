// Trackers 54 and 91 (30 Dec): why bank lines had an empty GL box, and the
// short reason each empty one now shows.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { isSureLine, lineNote } from "../components/v2/bankTransactions/lineCoding";
import type { BankTransaction } from "../components/v2/bankTransactions/types";
import { runAiPicks, type AiPicker } from "../lib/bankFeeds/aiPick";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { refreshSuggestions, type Suggestion } from "../lib/bankFeeds/suggest";
import { importCsv, listTransactions } from "../lib/bankFeeds/transactions";

import { BANK_TEST_DATABASE_URL as URL, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";
import { decideAndPost, saveChart } from "./helpers/posted";

const QB = "qb-blank";

describe("the note under an empty GL box", () => {
  const base = { mode: "fill" as const, aiPicksOn: true, shownGl: undefined, prefilled: false, paired: false, accountName: (id: string) => ({ ads: "Digital Marketing" })[id] };
  const line = (suggestion?: Partial<Suggestion>, over: Partial<BankTransaction> = {}) =>
    ({ id: "t", date: "2026-11-10", description: "HEYGEN", amount: -32.77, status: "review", suggestion: suggestion ? { kind: null, reason: "x", confidence: "low", ...suggestion } : undefined, ...over }) as unknown as BankTransaction;

  it("says which of the causes it is", () => {
    assert.equal(lineNote(line({}), { ...base, aiPicksOn: false }), "New payee. AI picks are off.");
    assert.match(lineNote(line({ ai: "none" }), base)!, /AI found no fitting account/);
    assert.match(lineNote(line({ ai: "failed" }), base)!, /AI didn't answer/);
    assert.match(lineNote(line({}), base)!, /New payee\. AI not asked yet/);
    assert.match(lineNote(line({ kind: "bill" }), { ...base, aiPicksOn: false })!, /paid a bill\. AI picks are off/);
    assert.match(lineNote(line({ kind: "transfer" }), base)!, /Looks like a transfer/);
    assert.match(lineNote(line({ kind: "exclude" }), base)!, /excluded/);
    assert.match(lineNote(line(undefined), { ...base, mode: "off" })!, /switched off/);
    assert.equal(lineNote(line(undefined), base), "Not checked yet.");
    assert.match(lineNote(line({}), { ...base, paired: true })!, /Suggested transfers/);
    assert.equal(lineNote(line({ kind: "expense", glAccountId: "ads" }), base), "Suggested: Digital Marketing.", "an answer that isn't in the box is named, not hidden");
  });

  it("marks a weak answer as a guess, and says nothing about a sure or a chosen one", () => {
    const filled = { ...base, shownGl: "ads", prefilled: true };
    assert.match(lineNote(line({ kind: "expense", glAccountId: "ads" }), filled)!, /guess: low confidence/);
    assert.equal(lineNote(line({ kind: "expense", glAccountId: "ads", confidence: "medium" }), filled), null);
    assert.match(lineNote(line({ kind: "expense", glAccountId: "ads", confidence: "medium", paidBills: true }), filled)!, /check Match/);
    assert.equal(lineNote(line({ kind: "expense", glAccountId: "ads" }), { ...filled, prefilled: false }), null, "a person's own choice");
    assert.equal(lineNote(line({}, { status: "excluded" }), base), null);
  });
});

describe("why lines stayed blank", { skip: URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  before(async () => {
    await resetBankTestDatabase(URL!);
    await __closeBankDbForTests();
    db = await openTestDb(URL!);
  });
  after(async () => {
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    await clearBankTestData(db);
    await saveChart(db, QB, [
      { id: "usd", name: "Wise USD", kind: "bank", type: "Bank", currency: "USD" },
      { id: "ads", name: "Digital Marketing", kind: "expense", type: "Expense" },
      { id: "dues", name: "Dues and Subscriptions", kind: "expense", type: "Expense" },
    ]);
    await db.companyLists.updateOne({ _id: QB }, { $set: { environment: "sandbox", provider: "quickbooks" } });
  });

  let n = 0;
  const line = async (description: string, amount = -32.77, currency = "USD") => {
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: `Wise ${currency}`, currency, rows: [{ date: `2026-11-${String((n++ % 27) + 1).padStart(2, "0")}`, description, amount }] });
    await refreshSuggestions(db, QB);
    return (await listTransactions(db, QB)).find((l) => l.description === description && !(l.status !== "review"))!;
  };
  const read = async (id: string) => (await listTransactions(db, QB)).find((l) => l.id === id) as unknown as BankTransaction;
  const suggestion = async (id: string) => (await read(id)).suggestion as unknown as Suggestion;
  const vendors = (list: { id: string; name: string; glAccountId?: string | null; currency?: string }[]) =>
    db.companyLists.updateOne({ _id: QB }, { $set: { vendorsAt: new Date(), vendors: list.map((v) => ({ id: v.id, name: v.name, taxCodeId: null, glAccountId: v.glAccountId ?? null, currency: v.currency ?? null })) } });
  const ai = (answer: (n: number) => string[]): { picker: AiPicker; calls: () => number } => {
    let calls = 0;
    return { calls: () => calls, picker: { model: "fake", async pick() { return { raw: { picks: answer(++calls).map((id) => ({ account_id: id, reason: "looks like software" })) } }; } } };
  };
  const run = (picker: AiPicker, opts = {}) => runAiPicks(db, QB, picker, { refresh: (k) => refreshSuggestions(db, QB, k), ...opts });

  /** An earlier HeyGen line that paid a bill, and a new one. */
  const paidBill = async () => {
    const old = await line("HEYGEN TECHNOLOGY", -29);
    await decideAndPost(db, { qbConnectionId: QB, id: old.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: "inv-1", vendorId: "v-heygen", payee: "HeyGen" } });
    return line("HEYGEN TECHNOLOGY", -32.77);
  };

  it("a payee known only from paid bills gets the account of a similar posted bill, as a guess", async () => {
    const t = await paidBill();
    assert.equal((await suggestion(t.id)).kind, "bill", "nothing to say about the account yet");
    const vec = (id: string, role: "query" | "memory", ref: string, gl: string | null) => ({ _id: `${QB}:${id}`, qbConnectionId: QB, kind: role === "query" ? ("bank" as const) : ("invoice" as const), role, ref, text: "HeyGen", textHash: "h", model: "m", vector: [1, 0], out: true, glAccountId: gl, taxCodeId: null, label: "HeyGen", date: "2026-11-01", amountCents: 2900, decidedAt: new Date().toISOString(), source: role === "query" ? ("bank" as const) : ("invoice" as const), embeddedAt: new Date() });
    await db.vectors.insertMany([vec("q", "query", t.id, null), vec("m", "memory", "inv-1", "ads")]);
    await refreshSuggestions(db, QB);
    const s = await suggestion(t.id);
    assert.deepEqual([s.kind, s.glAccountId, s.paidBills, s.autoCoded], ["expense", "ads", true, false]);
    assert.notEqual(s.confidence, "high");
    assert.match(s.reason, /check Match first/);
    assert.equal(isSureLine(await read(t.id)), false, "never in the group that posts together");
    assert.equal((await read(t.id)).categoryId, undefined, "nothing is saved on the line");
  });

  it("money from a customer whose earlier payments were matched stays with Match: no account is guessed", async () => {
    const old = await line("KAYANA CANADA INC", 2520, "CAD");
    await decideAndPost(db, { qbConnectionId: QB, id: old.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: "inv-9" } });
    const t = await line("KAYANA CANADA INC", 1000, "CAD");
    const asked = ai(() => ["ads"]);
    await run(asked.picker);
    assert.equal(asked.calls(), 0);
    const s = await suggestion(t.id);
    assert.deepEqual([s.kind, s.glAccountId ?? null], ["bill", null]);
    assert.match(lineNote(await read(t.id), { mode: "fill", aiPicksOn: true, shownGl: undefined, prefilled: false, paired: false, accountName: () => undefined })!, /paid an invoice: use Match/);
  });

  it("the AI is asked about it too, instead of being skipped", async () => {
    const t = await paidBill();
    assert.equal((await run(ai(() => ["ads"]).picker)).asked, 1);
    const s = await suggestion(t.id);
    assert.deepEqual([s.step, s.glAccountId, s.confidence, s.paidBills], ["ai", "ads", "low", true]);
  });

  it("even three agreeing expense posts stay a guess while most earlier lines paid bills", async () => {
    for (let i = 0; i < 4; i++) {
      const b = await line("HEYGEN TECHNOLOGY", -(20 + i));
      await decideAndPost(db, { qbConnectionId: QB, id: b.id, userId: "u1", patch: { status: "matched", matchedInvoiceId: `inv-${i}` } });
    }
    for (let i = 0; i < 3; i++) {
      const e = await line("HEYGEN TECHNOLOGY", -(40 + i));
      await decideAndPost(db, { qbConnectionId: QB, id: e.id, userId: "u1", patch: { status: "ready", glAccountId: "ads", vendorId: "v-heygen" } });
    }
    const t = await line("HEYGEN TECHNOLOGY", -60);
    const s = await suggestion(t.id);
    assert.deepEqual([s.glAccountId, s.confidence, s.autoCoded, s.paidBills], ["ads", "medium", false, true]);
  });

  it("uses the account saved on the vendor, when exactly one vendor fits the name and the currency", async () => {
    await vendors([{ id: "v1", name: "Anveo Inc.", glAccountId: "dues", currency: "USD" }]);
    const t = await line("ANVEO");
    const s = await suggestion(t.id);
    assert.deepEqual([s.step, s.glAccountId, s.vendorId, s.confidence, s.autoCoded], ["vendor_default", "dues", "v1", "medium", false]);
    assert.match(s.reason, /Vendor default for Anveo/);
    // Two vendors with the name in this currency: not ours to choose.
    await vendors([{ id: "v1", name: "Anveo Inc.", glAccountId: "dues", currency: "USD" }, { id: "v2", name: "Anveo", glAccountId: "ads", currency: "USD" }]);
    await refreshSuggestions(db, QB);
    assert.equal((await suggestion(t.id)).kind, null);
    // The same two in different currencies: the one that can be used on this account.
    await vendors([{ id: "v1", name: "Anveo Inc.", glAccountId: "dues", currency: "CAD" }, { id: "v2", name: "Anveo", glAccountId: "ads", currency: "USD" }]);
    await refreshSuggestions(db, QB);
    assert.equal((await suggestion(t.id)).vendorId, "v2");
    // A bank account, or one no longer in the chart, is never offered.
    await vendors([{ id: "v1", name: "Anveo", glAccountId: "usd", currency: "USD" }]);
    await refreshSuggestions(db, QB);
    assert.equal((await suggestion(t.id)).kind, null);
  });

  it("a money-in line never takes the vendor's expense account", async () => {
    await vendors([{ id: "v1", name: "Temu", glAccountId: "dues", currency: "USD" }]);
    assert.equal((await suggestion((await line("TEMU", 12)).id)).kind, null);
  });

  it("a failed AI call is tried once more, and a line that still has none says so", async () => {
    const t = await line("TEMU");
    const flaky = ai((n) => { if (n === 1) throw new Error("down"); return ["dues"]; });
    const out = await run(flaky.picker);
    assert.deepEqual([out.failed, flaky.calls()], [0, 2]);
    assert.equal((await suggestion(t.id)).glAccountId, "dues");

    const u = await line("WA BOARD OF ACCOUNTANC");
    await run(ai(() => { throw new Error("down"); }).picker);
    assert.equal((await suggestion(u.id)).ai, "failed");
    const v = await line("INDIGO PARKING", -9, "CAD");
    await run(ai(() => []).picker);
    assert.equal((await suggestion(v.id)).ai, "none");
  });

  it("a first import with more than 40 new payees is asked about in one go", async () => {
    const letters = "abcdefghijklmnopqrstuvwxyz";
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Wise USD", currency: "USD", rows: Array.from({ length: 60 }, (_, i) => ({ date: "2026-11-05", description: `${letters[i % 26]}${letters[Math.floor(i / 26)]}zorb shop`.toUpperCase(), amount: -(10 + i) })) });
    await refreshSuggestions(db, QB);
    const out = await run(ai(() => ["dues"]).picker);
    assert.equal(out.asked, 60);
  });

  it("the currency of the account doesn't stop a suggestion", async () => {
    const cad = await line("INDIGO PARKING", -9, "CAD");
    await decideAndPost(db, { qbConnectionId: QB, id: cad.id, userId: "u1", patch: { status: "ready", glAccountId: "dues" } });
    assert.equal((await suggestion((await line("INDIGO PARKING", -11, "USD")).id)).glAccountId, "dues");
  });

  it("the bank's own transfer category explains the empty box", async () => {
    const t = await line("CREDIT CARD 3333 PAYMENT", -25);
    await db.txns.updateOne({ _id: t.id }, { $set: { categoryDetailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" } });
    await refreshSuggestions(db, QB);
    assert.equal((await suggestion(t.id)).kind, "transfer");
  });
});
