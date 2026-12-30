// SERVER-ONLY. The rest of the Bank screen for the dashboard chat and the MCP
// connector (17 Dec, Saurabh: everything on the Bank screen also works from
// Claude). Each tool calls the same code as the screen's route, with the
// person's own token and role check, so Claude can never do more than the
// person could on the screen. Every change is in DESTRUCTIVE_TOOLS (tools.ts):
// it runs only after the person has seen what will change and said yes.
//
// Ids go to the model only so it can pass them to its next call; the system
// prompt forbids showing them to the person.
import { tidyBankText } from "@/lib/bankText";
import { after } from "next/server";

import { accountCurrency, accountNames, ensureVendorKnown, readLists, shownCurrencies } from "@/lib/bankFeeds/companyLists";
import { can } from "@/lib/bankFeeds/door";
import { linkFoundEntry } from "@/lib/bankFeeds/foundInLedger";
import { bankContext } from "@/lib/bankFeeds/http";
import { adapterFor, postingServices } from "@/lib/bankFeeds/ledger";
import { getLedgerContext } from "@/lib/bankFeeds/ledger/backend";
import { LedgerError, ledgerInvoicesRef, parseLedgerBillRef, parseLedgerInvoiceRef } from "@/lib/bankFeeds/ledger/types";
import { listNamedAccounts } from "@/lib/bankFeeds/ledgerMappings";
import { createRequest, hasPaperwork, paperworkEmail, paperworkEmailConfig, teamMembers } from "@/lib/bankFeeds/paperwork";
import { plaidGateway } from "@/lib/bankFeeds/plaid";
import { postLines } from "@/lib/bankFeeds/posting";
import type { TxnDoc } from "@/lib/bankFeeds/schema";
import { embedNewDecision } from "@/lib/bankFeeds/similarSync";
import { getItemForAccount, listAccountViews } from "@/lib/bankFeeds/store";
import { payeeKeyOf, refreshSuggestions } from "@/lib/bankFeeds/suggest";
import { syncItem } from "@/lib/bankFeeds/sync";
import { decide, importCsv, readPatch, refuseTransferPair, toView, type CsvRowIn, type DecisionPatch } from "@/lib/bankFeeds/transactions";
import { sendEmail } from "@/lib/email/send";
import { billsFor, closedBills, customerInvoicesFor, dialogCandidates, invoicesLeft, isExactAmount, isStrongMatch, rankInvoices, toCandidates, withLedgerBills, withLedgerInvoices } from "@/components/v2/bankTransactions/matching";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { listTaxCodes } from "./tools";

export const LINE_ID = /^[0-9a-f-]{36}$/i;

/** The person's own request to our bank routes' checks, made from the chat or the MCP. */
export const asRequest = (accessToken: string, qbConnectionId: string) =>
  new Request("http://chat.local/", { headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId } });

/** A refusal from a check (a Response) as a plain tool result. */
export async function refusal(res: Response): Promise<{ success: false; message: string }> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return { success: false, message: body?.error || "You can't do that on this company." };
}

type Ctx = Exclude<Awaited<ReturnType<typeof bankContext>>, Response>;
type Fail = { success: false; message: string; needs?: string[] };

const no = (message: string, extra: Record<string, unknown> = {}): Fail => ({ success: false, message, ...extra });
const UNKNOWN_LINE = "Unknown bank line. Call list_bank_lines first.";
const MAX_IMPORT_ROWS = 1000;
const TRANSFER_MAX_DAYS = 3;

/** What a person calls the line: the payee, the shop, or the bank's text. */
export const lineName = (l: Pick<TxnDoc, "payee" | "merchantName" | "counterpartyName" | "description">) => tidyBankText(l.payee || l.merchantName || l.counterpartyName || l.description);

/** Work after the answer (learning from a decision), as the screen's routes do; skipped outside a request (tests). */
function later(task: () => Promise<unknown>): void {
  try {
    after(() => task().catch((e) => console.error("[chat] after:", e instanceof Error ? e.message : e)));
  } catch {
    // Not inside a request: nothing to learn from in a test.
  }
}

async function open(accessToken: string, qbConnectionId: string, ability: Parameters<typeof bankContext>[1], live = false): Promise<Ctx | Fail> {
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), ability, live ? { requireLiveConnection: true } : {});
  return ctx instanceof Response ? refusal(ctx) : ctx;
}

async function findLine(ctx: Ctx, id: unknown): Promise<TxnDoc | null> {
  if (typeof id !== "string" || !LINE_ID.test(id)) return null;
  return ctx.db.txns.findOne({ _id: id, qbConnectionId: ctx.connection.id, removedAt: null });
}

/** After a person's decision: the screen's PATCH route learns from it (vendor defaults, other lines from this payee, step 3 memory). */
function learnFrom(ctx: Ctx, id: string, vendorId?: string | null): void {
  later(async () => {
    if (vendorId) await ensureVendorKnown(ctx.db, ctx.caller.accessToken, ctx.connection.id, vendorId).catch(() => false);
    const key = await payeeKeyOf(ctx.db, ctx.connection.id, id);
    if (key) await refreshSuggestions(ctx.db, ctx.connection.id, [key]);
    await embedNewDecision(ctx.db, ctx.connection.id);
  });
}

/** After a post: the post route scores the lines to review again and adds step 3 memory. */
export function learnFromPost(db: Ctx["db"], qbConnectionId: string): void {
  later(async () => {
    await refreshSuggestions(db, qbConnectionId);
    await embedNewDecision(db, qbConnectionId);
  });
}

/** Sends saved lines to QuickBooks/Xero, as the screen does after Match / Transfer; says plainly when it can't. */
async function send(ctx: Ctx, ids: string[], savedAs: string): Promise<Record<string, unknown>> {
  const provider = ctx.connection.providerName;
  if (!can(ctx.connection.role, "post")) return { success: true, message: `${savedAs} Your role can't send lines to ${provider}: someone who can post sends it from the Bank screen.` };
  try {
    const services = await postingServices(ctx.caller.accessToken, ctx.connection.id);
    const results = await postLines(ctx.db, services, { qbConnectionId: ctx.connection.id, ids, userId: ctx.caller.userId });
    const failed = results.find((r) => !r.ok);
    if (results.some((r) => r.ok)) learnFromPost(ctx.db, ctx.connection.id);
    return failed ? { success: false, message: `${savedAs} It wasn't sent to ${provider}: ${failed.error ?? "it was refused"}. It can be sent again from the Bank screen.`, saved: true } : { success: true, message: `${savedAs} Sent to ${provider}.` };
  } catch (error) {
    const why = error instanceof LedgerError ? error.message : `${provider} didn't answer`;
    return { success: false, message: `${savedAs} It wasn't sent: ${why}. It can be sent again from the Bank screen.`, saved: true };
  }
}

// ── read ─────────────────────────────────────────────────────────────────

type Suggestion = { kind?: string | null; glAccountId?: string; vendorId?: string; taxCodeId?: string; payee?: string; transferLabel?: string; confidence?: string; reason?: string; step?: string };

/**
 * ScanTrix's suggestion for a line, in names (lineCoding.ts LineSuggestion).
 * The one place list_bank_lines and get_bank_line both ask (21 Dec): only a
 * line still to review has one (a line a person posted is decided), nothing
 * learned is no suggestion, and money in is never an expense.
 */
export function suggestionView(l: TxnDoc, gl: Map<string, string>, vendors: Map<string, string>): Record<string, unknown> | null {
  if (l.status !== "review" || l.postingStatus) return null;
  const s = l.suggestion as Suggestion | null;
  if (!s || typeof s !== "object" || !("reason" in s)) return null;
  const kind = s.kind ?? (s.glAccountId ? "expense" : null);
  if (!kind) return null;
  // An expense with no GL account, vendor or payee suggests nothing (item 4).
  if (kind === "expense" && !s.glAccountId && !s.vendorId && !s.payee) return null;
  // The reason is written from the bank text; say so when the line shows another name.
  const about = lineName(l) !== tidyBankText(l.description) ? ` (about the bank text "${tidyBankText(l.description)}")` : "";
  return {
    kind: kind === "expense" && l.amountCents > 0 ? "income" : kind,
    glAccount: s.glAccountId ? (gl.get(s.glAccountId) ?? null) : null,
    glAccountId: s.glAccountId ?? null,
    vendor: s.vendorId ? (vendors.get(s.vendorId) ?? s.payee ?? null) : (s.payee ?? null),
    vendorId: s.vendorId ?? null,
    taxCodeId: s.taxCodeId ?? null,
    transferTo: s.transferLabel ?? null,
    confidence: s.confidence ?? null,
    reason: s.reason ? `${s.reason}${about}` : null,
  };
}

/** One line in full: its coding, ScanTrix's suggestion, bills it may pay, a possible transfer partner, entries already in the books, receipts. */
export async function getBankLine(accessToken: string, qbConnectionId: string, args: { transactionId: string }, loadInvoices: () => Promise<InvoiceRecord[]>): Promise<unknown> {
  const ctx = await open(accessToken, qbConnectionId, "view");
  if ("success" in ctx) return ctx;
  const line = await findLine(ctx, args.transactionId);
  if (!line) return no(UNKNOWN_LINE);
  const [gl, lists, requests] = await Promise.all([
    accountNames(ctx.db, qbConnectionId),
    readLists(ctx.db, qbConnectionId),
    ctx.db.paperwork.find({ qbConnectionId, lineIds: line._id }).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);
  const vendors = new Map((lists?.vendors ?? []).map((v) => [v.id, v.name]));
  const view = toView(line);
  const reviewing = line.status === "review" && !line.postingStatus;

  // Bills this line may pay: the screen's Match list (matching.ts), money out only.
  let bills: Record<string, unknown>[] | null = null;
  let billsNote: string | undefined;
  const provider = ctx.connection.providerName;
  // Every null says why (21 Dec): an unexplained null read as "no bills".
  // Money in pays a customer invoice (#55, 21 Dec): the screen's Match list for it.
  let customerInvoices: Record<string, unknown>[] | null = null;
  let invoicesNote: string | undefined;
  if (!reviewing) billsNote = "Only lines still to review are matched to bills.";
  else if (line.amountCents > 0) {
    billsNote = "Money coming in pays a customer invoice, not a bill: see invoicesItMayPay.";
    if (!can(ctx.connection.role, "code")) invoicesNote = "Your role can't match lines to invoices.";
    else if (ctx.connection.status === "reconnect_required") invoicesNote = `${ctx.connection.name} needs reconnecting to ${ctx.connection.providerName}, so its invoices can't be read. Reconnect it in ScanTrix.`;
    else {
      try {
        const ledger = await getLedgerContext(accessToken, qbConnectionId);
        const open = await (adapterFor(ledger.provider).openInvoices?.(ledger) ?? Promise.resolve([]));
        const matched = await ctx.db.txns.find({ qbConnectionId, removedAt: null, status: "matched", matchedInvoiceId: { $ne: null } }).toArray();
        // What is left of each invoice, as the screen counts it: one invoice can have several payments (30 Dec).
        const all = invoicesLeft(withLedgerInvoices([], open), matched.map(toView) as unknown as Parameters<typeof invoicesLeft>[1], line._id);
        const closed = closedBills([], all, new Set());
        // A line with a customer: every open invoice of that customer, as the screen lists them (23 Dec); else the near ones.
        const list = line.customerId
          ? customerInvoicesFor({ ...(view as unknown as Parameters<typeof customerInvoicesFor>[0]), customerId: line.customerId }, all, closed).slice(0, 25)
          : dialogCandidates(view as unknown as Parameters<typeof dialogCandidates>[0], all, closed, "").slice(0, 5);
        customerInvoices = list.map((c) => ({ invoiceId: c.id, customer: c.vendor, number: c.number || null, date: c.date, openBalance: c.total, invoiceTotal: c.fullTotal ?? null, currency: c.currency ?? null, sameAmount: isExactAmount(view, c), strongMatch: isStrongMatch(view, c) }));
      } catch {
        invoicesNote = `The customer invoices couldn't be read from ${ctx.connection.providerName}. Try again in a few minutes.`;
      }
    }
  } else if (line.amountCents === 0) billsNote = "Only money going out pays a bill.";
  else if (!can(ctx.connection.role, "code")) billsNote = "Your role can't match lines to bills.";
  else if (ctx.connection.status === "reconnect_required") billsNote = `${ctx.connection.name} needs reconnecting to ${provider}, so its bills can't be read. Reconnect it in ScanTrix.`;
  else {
    try {
      const [invoices, ledgerBills, matched] = await Promise.all([
        loadInvoices().then((all) => all.filter((i) => ["pending", "auto", "manual"].includes(String(i.postedStatus)))),
        getLedgerContext(accessToken, qbConnectionId).then((ledger) => adapterFor(ledger.provider).openBills?.(ledger) ?? []),
        ctx.db.txns.find({ qbConnectionId, removedAt: null, status: "matched", matchedInvoiceId: { $ne: null } }).toArray(),
      ]);
      const candidates = withLedgerBills(toCandidates(invoices), ledgerBills);
      const open = new Set(ledgerBills.map((b) => b.billId));
      // A ScanTrix bill already in the books with nothing left to pay is closed (the screen asks paid-bills; open bills say the same).
      const paid = new Set(candidates.filter((c) => c.billId && !c.id.startsWith("ledger:") && ledgerBills.length > 0 && !open.has(c.billId)).map((c) => c.billId as string));
      const usable = billsFor(view as unknown as Parameters<typeof billsFor>[0], candidates, closedBills(matched.map(toView) as unknown as Parameters<typeof closedBills>[0], candidates, paid));
      bills = rankInvoices(view, usable).slice(0, 5).map((c) => ({
        billId: c.id,
        vendor: c.vendor,
        number: c.number || null,
        date: c.date,
        amount: c.total,
        sameAmount: isExactAmount(view, c),
        strongMatch: isStrongMatch(view, c),
        inAccountingSoftware: Boolean(c.billId),
      }));
    } catch {
      billsNote = `The bills couldn't be read from ${provider}. Try again in a few minutes.`;
    }
  }

  // A possible transfer: the same amount the other way, in another account, within 3 days (transferPairs.ts, without the mapping checks).
  let transferPartners: Record<string, unknown>[] = [];
  if (reviewing && line.amountCents !== 0) {
    const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
    const partners = await ctx.db.txns
      .find({ qbConnectionId, removedAt: null, status: "review", postingStatus: null, amountCents: -line.amountCents, accountLabel: { $ne: line.accountLabel }, _id: { $nin: line.notTransferWith ?? [] } })
      .limit(20)
      .toArray();
    transferPartners = partners
      .filter((p) => Math.abs(day(p.date) - day(line.date)) <= TRANSFER_MAX_DAYS * 86_400_000 && !(p.notTransferWith ?? []).includes(line._id))
      .slice(0, 3)
      .map((p) => ({ transactionId: p._id, date: p.date, description: lineName(p), amount: p.amountCents / 100, account: p.accountLabel }));
  }

  return {
    id: line._id,
    date: line.date,
    description: lineName(line),
    bankText: tidyBankText(line.description),
    amount: line.amountCents / 100,
    currency: (await shownCurrencies(ctx.db, qbConnectionId, [line]))(line) ?? undefined,
    moneyIn: line.amountCents > 0,
    account: line.accountLabel,
    status: line.postingStatus === "posted" ? "posted" : line.status === "review" ? "to_review" : line.status,
    postError: line.postingStatus === "failed" ? (line.posting?.error ?? "It wasn't accepted.") : null,
    glAccount: line.glAccountId ? (gl.get(line.glAccountId) ?? "an account not in the saved chart") : null,
    vendor: line.vendorId ? (vendors.get(line.vendorId) ?? null) : null,
    // The Vendor / Customer column can hold a customer (23 Dec); its name is saved as the payee.
    ...(line.customerId ? { customer: line.payee ?? "a customer" } : {}),
    taxCodeId: line.taxCodeId ?? null,
    // The name next to the id (21 Dec, item 15); left out when the tax codes can't be read.
    taxCode: line.taxCodeId ? (await listTaxCodes(accessToken, qbConnectionId).catch(() => null))?.taxCodes.find((t) => t.id === line.taxCodeId)?.name : undefined,
    payee: line.payee ?? null,
    transferTo: line.transferLabel ?? null,
    suggestion: suggestionView(line, gl, vendors),
    billsItMayPay: bills,
    billsNote,
    ...(line.amountCents > 0 && reviewing ? { invoicesItMayPay: customerInvoices, invoicesNote } : {}),
    possibleTransferPartners: transferPartners,
    // Null = never checked (an empty list would read as "none found").
    entriesAlreadyInBooks: line.ledgerCandidates == null ? null : line.ledgerCandidates.map((e) => ({ entryKey: e.key, label: e.label, name: e.name, date: e.date, amount: e.amountCents / 100 })),
    entriesNote:
      line.ledgerCandidates != null
        ? undefined
        : ctx.connection.status === "reconnect_required"
          ? `${ctx.connection.name} needs reconnecting to ${ctx.connection.providerName}, so entries already there couldn't be checked.`
          : `This line has not been checked against ${ctx.connection.providerName} yet.`,
    receipts: (line.attachments ?? []).map((a) => a.name),
    hasPaperwork: hasPaperwork(line),
    receiptRequests: requests.map((r) => ({ askedOf: r.assignee.name, status: r.status, askedOn: r.createdAt.toISOString().slice(0, 10) })),
  };
}

/** The company's bank accounts: connected banks with their sync state, and accounts known only by name (statement files). */
export async function listBankAccounts(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const ctx = await open(accessToken, qbConnectionId, "view");
  if ("success" in ctx) return ctx;
  const [accounts, named] = await Promise.all([listAccountViews(ctx.db, qbConnectionId), listNamedAccounts(ctx.db, qbConnectionId)]);
  return {
    connectedBanks: accounts.map((a) => ({
      accountId: a.id,
      bank: a.institutionName,
      name: a.name,
      last4: a.mask ?? null,
      currency: a.currency,
      balance: a.currentBalance,
      lastSynced: a.lastSyncedAt,
      status: a.status === "needs_relogin" ? "needs the bank sign-in again (Bank screen)" : a.status,
      inAccountingSoftwareAs: a.mappedGlAccountName ?? null,
    })),
    statementAccounts: named.map((n) => ({ name: n.accountLabel, lines: n.lines, inAccountingSoftwareAs: n.mappedLedgerAccountName ?? null })),
    note: accounts.length === 0 ? "No bank is connected. Connecting a bank needs the bank's own sign-in window, so it is done on the Bank screen." : undefined,
  };
}

// ── change ───────────────────────────────────────────────────────────────

export interface CodeBankLineArgs {
  transactionId: string;
  glAccountId?: string;
  vendorId?: string;
  taxCodeId?: string;
  payee?: string;
}

/** The line dialog's boxes: save GL account, vendor, tax code or payee without posting. */
export async function codeBankLine(accessToken: string, qbConnectionId: string, args: CodeBankLineArgs): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return no(UNKNOWN_LINE);
  if (!args.glAccountId && !args.vendorId && !args.taxCodeId && !args.payee) return no("Say what to set: a GL account, vendor, tax code or payee.");
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const patch = readPatch({ categoryId: args.glAccountId, vendorId: args.vendorId, taxCodeId: args.taxCodeId, payee: args.payee });
  if (typeof patch === "string") return no(patch);
  const decided = await decide(ctx.db, { qbConnectionId, id: args.transactionId, userId: ctx.caller.userId, patch, action: "bank.decision" });
  if (!decided.ok) return no(decided.error);
  learnFrom(ctx, args.transactionId, patch.vendorId);
  return { success: true, message: "Saved on the line. It isn't posted yet." };
}

/** Restore from Excluded (or Undo a transfer / match not yet sent): back to To review. */
export async function restoreBankLine(accessToken: string, qbConnectionId: string, args: { transactionId: string }): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return no(UNKNOWN_LINE);
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const decided = await decide(ctx.db, { qbConnectionId, id: args.transactionId, userId: ctx.caller.userId, patch: { status: "review" }, action: "bank.restore" });
  return decided.ok ? { success: true, message: "Back in To review." } : no(decided.error);
}

const BILL_REF = /^(ledger:[^:]{1,40}:[^:]{1,40}|[A-Za-z0-9_-]{1,64})$/;

export interface MatchArgs {
  transactionId: string;
  billId?: string;
  /** Money in: several invoices of one customer, paid by one payment (23 Dec). */
  invoiceIds?: string[];
}

/** The saved match for these args: one bill, one invoice, or several invoices of one customer. A string starting "!" is the refusal. */
export function matchRefOf(args: Pick<MatchArgs, "billId" | "invoiceIds">): string {
  const ids = Array.isArray(args.invoiceIds) && args.invoiceIds.length > 0 ? args.invoiceIds : null;
  if (!ids) {
    const ref = typeof args.billId === "string" ? args.billId : "";
    return BILL_REF.test(ref) || parseLedgerInvoiceRef(ref) ? ref : "!Unknown bill. Call get_bank_line to see the bills this line may pay.";
  }
  const parts = ids.map((id) => (typeof id === "string" ? parseLedgerInvoiceRef(id) : null));
  if (parts.some((p) => !p || p.invoiceIds.length !== 1)) return "!Unknown invoice. Use invoiceIds from get_bank_line's invoicesItMayPay.";
  const customers = new Set(parts.map((p) => p?.customerId));
  if (customers.size > 1) return "!All the invoices in one payment must be from the same customer.";
  const ref = ledgerInvoicesRef(parts.map((p) => p?.invoiceId as string), [...customers][0] as string);
  return parseLedgerInvoiceRef(ref) ? ref : "!Pick up to 25 different invoices from one customer.";
}

/** Match: the line paid a bill (or a customer's invoices), then it is sent as that payment (the screen's Match, then Send). */
export async function matchBankLineToBill(accessToken: string, qbConnectionId: string, args: MatchArgs, loadInvoices: () => Promise<InvoiceRecord[]>): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return no(UNKNOWN_LINE);
  const ref = matchRefOf(args);
  if (ref.startsWith("!")) return no(ref.slice(1));
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const line = await findLine(ctx, args.transactionId);
  if (!line) return no(UNKNOWN_LINE);
  // Money in pays a customer invoice (invoicesItMayPay), money out a bill (#55).
  const invoiceRef = parseLedgerInvoiceRef(ref);
  if (line.amountCents > 0 && !invoiceRef) return no("Money coming in pays a customer invoice. Use one from get_bank_line's invoicesItMayPay.");
  if (line.amountCents <= 0 && invoiceRef) return no("Only money coming in pays a customer invoice.");
  if (line.amountCents === 0) return no("Only money going out pays a bill.");
  // A ScanTrix bill not in the books yet is matched, but can't be sent until it is posted.
  const inBooks = parseLedgerBillRef(ref) || invoiceRef ? true : Boolean((await loadInvoices()).find((i) => i._id === ref)?.quickbooks?.billId);
  const decided = await decide(ctx.db, { qbConnectionId, id: args.transactionId, userId: ctx.caller.userId, patch: { status: "matched", matchedInvoiceId: ref }, action: "bank.match" });
  if (!decided.ok) return no(decided.error);
  if (!inBooks) return { success: true, message: `Matched. Post the bill to ${ctx.connection.providerName} first, then send this line from the Matched tab.` };
  return send(ctx, [args.transactionId], "Matched.");
}

export interface TransferArgs {
  transactionId: string;
  /** The other account's name (a connected bank or a statement account). */
  otherAccount?: string;
  /** The other side of the transfer, when it is a line here too (get_bank_line possibleTransferPartners). */
  otherTransactionId?: string;
}

/** Transfer: money moved between two of the company's own accounts; sent as one transfer entry (posting.ts marks the other side). */
export async function markBankLineTransfer(accessToken: string, qbConnectionId: string, args: TransferArgs): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return no(UNKNOWN_LINE);
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const line = await findLine(ctx, args.transactionId);
  if (!line) return no(UNKNOWN_LINE);
  if (args.otherTransactionId) {
    const other = await findLine(ctx, args.otherTransactionId);
    if (!other || other._id === line._id) return no("Unknown other line. Use one from get_bank_line's possible transfer partners.");
    if (other.amountCents !== -line.amountCents) return no("The two lines must be the same amount, one in and one out.");
    const side = (t: TxnDoc, o: TxnDoc): DecisionPatch => ({ status: "transfer", transferLabel: o.accountLabel, transferAccountId: o.accountId ?? null, matchedInvoiceId: null });
    for (const [t, o] of [[line, other], [other, line]] as const) {
      const decided = await decide(ctx.db, { qbConnectionId, id: t._id, userId: ctx.caller.userId, patch: side(t, o), action: "bank.transfer" });
      if (!decided.ok) return no(decided.error);
    }
    return send(ctx, [line.amountCents < 0 ? line._id : other._id], "Both lines marked as a transfer.");
  }
  const name = (args.otherAccount ?? "").trim().slice(0, 200);
  if (!name) return no("Ask which account the money moved to or from.", { needs: ["otherAccount"] });
  if (name.toLowerCase() === line.accountLabel.toLowerCase()) return no("A transfer goes to a different account than the line's own.");
  const connected = (await listAccountViews(ctx.db, qbConnectionId)).find((a) => a.name.toLowerCase() === name.toLowerCase());
  const decided = await decide(ctx.db, { qbConnectionId, id: line._id, userId: ctx.caller.userId, patch: { status: "transfer", transferLabel: connected?.name ?? name, transferAccountId: connected?.id ?? null }, action: "bank.transfer" });
  if (!decided.ok) return no(decided.error);
  return send(ctx, [line._id], "Marked as a transfer.");
}

/** "Not this" on a suggested transfer: the two lines are never paired again. */
export async function notATransfer(accessToken: string, qbConnectionId: string, args: { transactionId: string; otherTransactionId: string }): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "") || !LINE_ID.test(args.otherTransactionId ?? "")) return no(UNKNOWN_LINE);
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const ok = await refuseTransferPair(ctx.db, { qbConnectionId, ids: [args.transactionId, args.otherTransactionId], userId: ctx.caller.userId });
  return ok ? { success: true, message: "Both lines stay in To review. ScanTrix won't pair them again." } : no("Those lines aren't here any more.");
}

/** The line is already in the books (someone entered it in QuickBooks/Xero): link it, nothing new is posted. */
export async function linkBankLineToLedgerEntry(accessToken: string, qbConnectionId: string, args: { transactionId: string; entryKey: string }): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return no(UNKNOWN_LINE);
  const key = typeof args.entryKey === "string" ? args.entryKey.slice(0, 200) : "";
  if (!key) return no("Pick the entry from get_bank_line's entries already in the books.");
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const result = await linkFoundEntry(ctx.db, { qbConnectionId, id: args.transactionId, key, userId: ctx.caller.userId, provider: ctx.connection.providerId });
  return result.ok ? { success: true, message: `Linked to the entry in ${ctx.connection.providerName}. Moved to Matched.` } : no(result.error);
}

export interface RequestReceiptArgs {
  transactionIds: string[];
  /** The team member's email (list_team_members). */
  email: string;
  note?: string;
}

/** Find who to ask before the person confirms: on the team, has joined ScanTrix, not yourself. */
async function findAssignee(ctx: Ctx, email: string) {
  const team = await teamMembers(ctx.caller.accessToken, ctx.connection.id).catch(() => null);
  if (!team) return { error: "ScanTrix couldn't load the team just now. Try again." };
  const wanted = email.trim().toLowerCase();
  const me = team.find((m) => m.userId === ctx.caller.userId);
  // An email, or a name as people say it ("Ritika"): a name must match exactly one teammate.
  const byName = wanted.includes("@") ? [] : team.filter((m) => (m.name ?? "").toLowerCase().split(/\s+/).includes(wanted) || (m.name ?? "").toLowerCase() === wanted);
  const assignee = team.find((m) => (m.email ?? "").toLowerCase() === wanted) ?? (byName.length === 1 ? byName[0] : undefined);
  if (!assignee) return { error: byName.length > 1 ? "More than one teammate has that name. Which one? Give their email." : "Nobody with that name or email is on this team." };
  if (assignee.userId === ctx.caller.userId) return { error: "That's you. Ask a teammate for the receipt." };
  if (!assignee.askable) return { error: "That person hasn't joined ScanTrix yet, so they can't be asked." };
  return { assignee, me };
}

export async function checkRequestReceipt(accessToken: string, qbConnectionId: string, args: RequestReceiptArgs): Promise<Fail | null> {
  const ids = Array.isArray(args.transactionIds) ? args.transactionIds.filter((x) => typeof x === "string") : [];
  if (ids.length === 0 || !ids.every((id) => LINE_ID.test(id))) return no(UNKNOWN_LINE);
  if (!(args.email ?? "").trim()) return no("Ask who should send the receipt, by email.", { needs: ["email"] });
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const found = await findAssignee(ctx, args.email);
  return "error" in found ? no(found.error as string) : null;
}

/** Paperwork: ask a teammate for the receipts of some lines; they get a link (and an email when this server sends email). */
export async function requestReceipt(accessToken: string, qbConnectionId: string, args: RequestReceiptArgs, appUrl?: string): Promise<unknown> {
  const refused = await checkRequestReceipt(accessToken, qbConnectionId, args);
  if (refused) return refused;
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const found = await findAssignee(ctx, args.email);
  if ("error" in found) return no(found.error as string);
  const { assignee, me } = found;
  const created = await createRequest(ctx.db, {
    qbConnectionId,
    requestedBy: { userId: ctx.caller.userId, name: me?.name?.trim() || "A teammate", email: null },
    assignee: { userId: assignee.userId, name: assignee.name, email: assignee.email },
    lineIds: args.transactionIds.slice(0, 200),
    note: typeof args.note === "string" ? args.note.slice(0, 500) : null,
  });
  if (!created.ok) return no(created.error);
  // The same short email as the screen's request (paperwork route), when this server can send email.
  const config = paperworkEmailConfig();
  let emailed: boolean | null = null;
  if (config && assignee.email && appUrl) {
    const lines = await ctx.db.txns.find({ qbConnectionId, _id: { $in: created.request.lineIds } }, { projection: { date: 1, description: 1, amountCents: 1, currency: 1 } }).toArray();
    const mail = paperworkEmail({ request: created.request, companyName: ctx.connection.name, link: `${appUrl}/bank-transactions?tab=requests`, lines });
    const sent = await sendEmail({ from: config.from, to: [assignee.email], ...mail }, config.apiKey);
    emailed = sent.ok;
    if (!sent.ok) console.error("[chat] paperwork email", sent.reason);
    await ctx.db.paperwork.updateOne({ _id: created.request._id }, { $set: { emailed } });
  }
  return { success: true, message: `Asked ${assignee.name} for the receipt${created.request.lineIds.length === 1 ? "" : "s"}.${emailed ? " They got an email with a link." : " They see it on the Bank screen's Requests tab."}` };
}

/** Where to upload a receipt: a file can't travel through the chat, so the person uploads it on the Bank screen. */
export async function attachReceipt(accessToken: string, qbConnectionId: string, args: { transactionId: string }, appUrl?: string): Promise<unknown> {
  const ctx = await open(accessToken, qbConnectionId, "paperwork");
  if ("success" in ctx) return ctx;
  const line = await findLine(ctx, args.transactionId);
  if (!line) return no(UNKNOWN_LINE);
  const request = await ctx.db.paperwork.findOne({ qbConnectionId, lineIds: line._id, status: "open", "assignee.userId": ctx.caller.userId });
  const base = appUrl ?? "";
  if (request) return { success: true, uploadLink: `${base}/bank-transactions?tab=requests`, message: "Open the link, find this line under your requests and upload the photo or PDF (up to 4 MB)." };
  return {
    success: true,
    uploadLink: null,
    message: "Receipts are added through a receipt request: ask the person who has the receipt with request_receipt, and they upload it from their link. When someone asks you, your link is in their email and on the Bank screen's Requests tab.",
  };
}

/** Sync now: asks the bank (through Plaid) for what it already has. Changes nothing in the books. */
export async function syncBankAccount(accessToken: string, qbConnectionId: string, args: { accountId?: string; accountName?: string }): Promise<unknown> {
  const ctx = await open(accessToken, qbConnectionId, "view");
  if ("success" in ctx) return ctx;
  const accounts = await listAccountViews(ctx.db, qbConnectionId);
  const wanted = (args.accountName ?? "").trim().toLowerCase();
  const account = accounts.find((a) => a.id === args.accountId) ?? (wanted ? accounts.find((a) => a.name.toLowerCase().includes(wanted) || a.institutionName.toLowerCase().includes(wanted)) : accounts.length === 1 ? accounts[0] : undefined);
  if (!account) return no(accounts.length === 0 ? "No bank is connected on this company." : "Which bank account? Call list_bank_accounts.");
  if (account.status === "needs_relogin") return no("The bank needs its sign-in again. Open the Bank screen's Connected accounts and choose Reconnect.");
  const found = await getItemForAccount(ctx.db, qbConnectionId, account.id);
  if (!found) return no("That bank account isn't connected.");
  const outcome = await syncItem(ctx.db, plaidGateway(ctx.config), ctx.config, found.item._id, ctx.caller.userId);
  if (outcome.status === "synced") return { success: true, message: `Synced ${account.name}: ${outcome.added} new line${outcome.added === 1 ? "" : "s"}${outcome.modified ? `, ${outcome.modified} changed` : ""}${outcome.removed ? `, ${outcome.removed} removed` : ""}.` };
  if (outcome.status === "busy") return { success: true, message: "It is syncing already. Check again in a minute." };
  if (outcome.status === "login_required") return no("The bank needs its sign-in again. Open the Bank screen's Connected accounts and choose Reconnect.");
  return no("The bank didn't answer. Try again in a few minutes.");
}

export interface ImportStatementArgs {
  accountName: string;
  rows: { date: string; description?: string; amount: number }[];
}

/** Rows read from a statement file: the screen's Import (the browser reads the CSV; here the AI does). Same checks as the route. */
export function readStatementRows(args: ImportStatementArgs): { rows: CsvRowIn[] } | Fail {
  if (!(args.accountName ?? "").trim()) return no("Ask which bank account the statement is for.", { needs: ["accountName"] });
  const raw = Array.isArray(args.rows) ? args.rows : [];
  if (raw.length === 0) return no("No rows to import.");
  if (raw.length > MAX_IMPORT_ROWS) return no(`At most ${MAX_IMPORT_ROWS} rows at a time here. For a bigger file use Import on the Bank screen.`);
  const rows: CsvRowIn[] = [];
  for (const r of raw) {
    const date = typeof r?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null;
    const amount = typeof r?.amount === "number" && Number.isFinite(r.amount) ? r.amount : null;
    if (!date || amount === null) return no("Each row needs a date (YYYY-MM-DD) and an amount (negative = money out).");
    rows.push({ date, amount, description: typeof r.description === "string" ? r.description.slice(0, 500) : "" });
  }
  return { rows };
}

export async function importBankStatement(accessToken: string, qbConnectionId: string, args: ImportStatementArgs): Promise<unknown> {
  const read = readStatementRows(args);
  if ("success" in read) return read;
  const ctx = await open(accessToken, qbConnectionId, "code");
  if ("success" in ctx) return ctx;
  const accountLabel = args.accountName.trim().slice(0, 200);
  const result = await importCsv(ctx.db, { qbConnectionId, userId: ctx.caller.userId, accountLabel, rows: read.rows, currency: await accountCurrency(ctx.db, qbConnectionId, { label: accountLabel }) });
  if (result.added > 0) await refreshSuggestions(ctx.db, qbConnectionId).catch((e) => console.error("[chat] suggestions", e instanceof Error ? e.message : e));
  return { success: true, message: `Imported ${result.added} line${result.added === 1 ? "" : "s"} into ${accountLabel}${result.duplicates ? ` (${result.duplicates} already there, skipped)` : ""}. They are in To review.` };
}
