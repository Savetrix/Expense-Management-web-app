// SERVER-ONLY. Chat step 3 (30 Nov chat brief): the chat can do the daily
// work of the other screens — bank lines, reimbursements, month-end
// prepayments and the team. Each tool calls the same code as its screen, with
// the person's own token and role check, so the chat can never do more than
// the person could on that screen. Every change is in DESTRUCTIVE_TOOLS
// (tools.ts): it runs only after the person clicks Confirm in the app.
//
// Ids go to the model only so it can pass them to its next call; the system
// prompt forbids showing them to the person.
import { SAVETRIX_API_BASE_URL } from "@/lib/bankFeeds/config";
import { tidyBankText } from "@/lib/bankText";
import { accountNames, readLists, shownCurrencies } from "@/lib/bankFeeds/companyLists";
import { refreshSuggestions, scoredUnderOldRules } from "@/lib/bankFeeds/suggest";
import { authorizeBank, staleNote } from "@/lib/bankFeeds/door";
import { bankContext } from "@/lib/bankFeeds/http";
import { postingServices } from "@/lib/bankFeeds/ledger";
import { LedgerError } from "@/lib/bankFeeds/ledger/types";
import { postLines } from "@/lib/bankFeeds/posting";
import { decide, readPatch, TO_REVIEW_FILTER } from "@/lib/bankFeeds/transactions";
import { asRequest, learnFromPost, LINE_ID, lineName, refusal, suggestionView } from "./bankTools";

const BACKEND_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const LIST_MAX = 25;



async function backend(method: "GET" | "POST" | "DELETE", path: string, accessToken: string, qbConnectionId: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${SAVETRIX_API_BASE_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(method === "GET" ? 15_000 : 90_000),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as { data?: Record<string, unknown>; message?: string } | null;
  if (!res.ok) throw new Error(json?.message || `That didn't work (${res.status}).`);
  return json?.data ?? {};
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── bank lines ───────────────────────────────────────────────────────────

/** The Bank screen's tabs. To review holds lines still to decide, and decided ones not sent yet or refused. */
const TAB_FILTERS: Record<string, Record<string, unknown>> = {
  to_review: TO_REVIEW_FILTER,
  posted: { postingStatus: "posted", status: { $in: ["ready", "review"] } },
  matched: { status: "matched", postingStatus: { $ne: "failed" }, $nor: [{ postingStatus: null, "posting.error": { $type: "string" } }] },
  transfer: { status: "transfer" },
  excluded: { status: "excluded" },
  all: {},
};

export async function listBankLines(accessToken: string, qbConnectionId: string, args: { search?: string; tab?: string; account?: string }): Promise<unknown> {
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "view");
  if (ctx instanceof Response) return refusal(ctx);
  const search = typeof args.search === "string" ? args.search.trim().slice(0, 60) : "";
  // A search with no tab looks in every tab (21 Dec, item 17): excluded lines were missed.
  const tab = typeof args.tab === "string" && args.tab in TAB_FILTERS ? args.tab : search ? "all" : "to_review";
  const filter: Record<string, unknown> = { qbConnectionId, removedAt: null, ...TAB_FILTERS[tab] };
  if (typeof args.account === "string" && args.account.trim()) filter.accountLabel = { $regex: escapeRegex(args.account.trim().slice(0, 80)), $options: "i" };
  if (search) {
    const re = { $regex: escapeRegex(search), $options: "i" };
    filter.$and = [{ $or: [{ description: re }, { payee: re }, { merchantName: re }, { counterpartyName: re }] }];
  }
  // After a release the Bank screen scores old suggestions again on open; a chat or Claude list does the same.
  if (await scoredUnderOldRules(ctx.db, qbConnectionId)) await refreshSuggestions(ctx.db, qbConnectionId);
  const [total, lines, names, lists] = await Promise.all([
    ctx.db.txns.countDocuments(filter),
    ctx.db.txns.find(filter).sort({ date: -1, _id: 1 }).limit(LIST_MAX).toArray(),
    accountNames(ctx.db, qbConnectionId),
    readLists(ctx.db, qbConnectionId),
  ]);
  const vendorName = new Map((lists?.vendors ?? []).map((v) => [v.id, v.name]));
  const currencyOf = await shownCurrencies(ctx.db, qbConnectionId, lines);
  const noCurrency = [...new Set(lines.filter((l) => !currencyOf(l)).map((l) => l.accountLabel ?? "an account"))];
  return {
    searched: tab === "all" ? "every tab (each line's status says where it is)" : tab,
    total,
    shown: lines.length,
    lines: lines.map((l) => {
      const s = suggestionView(l, names, vendorName);
      return {
        id: l._id,
        date: l.date,
        description: lineName(l),
        bankText: tidyBankText(l.description),
        amount: l.amountCents / 100,
        currency: currencyOf(l) ?? undefined,
        moneyIn: l.amountCents > 0,
        account: l.accountLabel,
        status: l.postingStatus === "posted" ? "posted" : l.status === "review" ? "to_review" : l.status,
        glAccount: l.glAccountId ? (names.get(l.glAccountId) ?? "an account not in the saved chart") : null,
        vendor: l.vendorId ? (vendorName.get(l.vendorId) ?? null) : null,
        ...(l.customerId ? { customer: l.payee ?? "a customer" } : {}),
        suggestion: s,
        postFailed: l.postingStatus === "failed",
      };
    }),
    currencyNote: noCurrency.length
      ? `No currency is known for lines from ${noCurrency.map((a) => `"${a}"`).join(", ")}: the account isn't linked to a ${ctx.connection.providerName} account, and the company's home currency isn't saved yet (it is read when ${ctx.connection.providerName} is connected). Don't guess one.`
      : undefined,
    staleNote: staleNote(ctx.connection),
    note: total > LIST_MAX ? `Only the newest ${LIST_MAX} are listed; search narrows it, and the Bank Transactions screen shows them all.` : undefined,
  };
}

export interface PostBankLineArgs {
  transactionId: string;
  glAccountId?: string;
  vendorId?: string;
  taxCodeId?: string;
}

/** Before the Confirm button: the line exists, waits for review, and will have a GL account. */
export async function checkPostBankLine(accessToken: string, qbConnectionId: string, args: PostBankLineArgs): Promise<{ success: false; message: string } | null> {
  if (!LINE_ID.test(args.transactionId ?? "")) return { success: false, message: "Unknown bank line. Call list_bank_lines first." };
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "post", { requireLiveConnection: true });
  if (ctx instanceof Response) return refusal(ctx);
  const line = await ctx.db.txns.findOne({ _id: args.transactionId, qbConnectionId, removedAt: null });
  if (!line) return { success: false, message: "That bank line isn't on this company. Call list_bank_lines again." };
  if (line.postingStatus === "posted" || line.postingStatus === "processing") return { success: false, message: "That line is already posted." };
  if (!args.glAccountId && !line.glAccountId) return { success: false, message: "Pick a GL account before posting: call list_gl_accounts with part of the name the person gives." };
  return null;
}

/** The bank screen's Post: save the coding as ready, then send the line to QuickBooks/Xero. */
export async function postBankLine(accessToken: string, qbConnectionId: string, args: PostBankLineArgs): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return { success: false, message: "Unknown bank line. Call list_bank_lines first." };
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "post", { requireLiveConnection: true });
  if (ctx instanceof Response) return refusal(ctx);
  const patch = readPatch({ status: "ready", categoryId: args.glAccountId, vendorId: args.vendorId, taxCodeId: args.taxCodeId });
  if (typeof patch === "string") return { success: false, message: patch };
  const decided = await decide(ctx.db, { qbConnectionId, id: args.transactionId, userId: ctx.caller.userId, patch, action: "bank.chat_post" });
  if (!decided.ok) return { success: false, message: decided.error };
  try {
    const services = await postingServices(accessToken, qbConnectionId);
    const [result] = await postLines(ctx.db, services, { qbConnectionId, ids: [args.transactionId], userId: ctx.caller.userId });
    if (result?.ok) learnFromPost(ctx.db, qbConnectionId);
    return result?.ok
      ? { success: true, message: `Posted to ${ctx.connection.providerName}.` }
      : { success: false, message: result?.error ?? "It couldn't be posted.", savedAsReady: true };
  } catch (error) {
    const message = error instanceof LedgerError ? error.message : "It couldn't be posted.";
    return { success: false, message, savedAsReady: true };
  }
}

/** The bank screen's Exclude: the line isn't part of the books (Restore on the screen undoes it). */
export async function excludeBankLine(accessToken: string, qbConnectionId: string, args: { transactionId: string }): Promise<unknown> {
  if (!LINE_ID.test(args.transactionId ?? "")) return { success: false, message: "Unknown bank line. Call list_bank_lines first." };
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "code");
  if (ctx instanceof Response) return refusal(ctx);
  const decided = await decide(ctx.db, { qbConnectionId, id: args.transactionId, userId: ctx.caller.userId, patch: { status: "excluded" }, action: "bank.chat_exclude" });
  return decided.ok ? { success: true, message: "Excluded. It can be restored from the Transfers / Excluded tab." } : { success: false, message: decided.error };
}

// ── reimbursements ───────────────────────────────────────────────────────

type Approvable = { id?: string; status?: string; approver?: { userId?: string } | null; createdAt?: string; currency?: string | null };
type Claim = Approvable & { claimant?: { name?: string }; total?: number; month?: string; receipts?: { vendor?: string; amount?: number }[] };
type Trip = Approvable & { driver?: { name?: string }; amount?: number; km?: number; date?: string; purpose?: string };

async function caller(accessToken: string, qbConnectionId: string) {
  const door = await authorizeBank(asRequest(accessToken, qbConnectionId), "paperwork");
  return door.ok ? door : null;
}

export async function listReimbursementsToApprove(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const door = await caller(accessToken, qbConnectionId);
  if (!door) return { success: false, message: "You can't see reimbursements on this company." };
  const [claimsData, tripsData] = await Promise.all([
    backend("GET", "/expense-claims", accessToken, qbConnectionId),
    backend("GET", "/mileage/journeys", accessToken, qbConnectionId).catch(() => ({ journeys: [] })),
  ]);
  const mine = (x: Approvable) => x.status === "awaiting_review" && x.approver?.userId === door.caller.userId;
  const claims = (Array.isArray(claimsData.claims) ? (claimsData.claims as Claim[]) : []).filter(mine);
  const trips = (Array.isArray(tripsData.journeys) ? (tripsData.journeys as Trip[]) : []).filter(mine);
  return {
    claims: claims.map((c) => ({ kind: "claim", id: c.id, person: c.claimant?.name ?? null, month: c.month ?? null, total: c.total ?? null, currency: c.currency ?? null, receipts: (c.receipts ?? []).map((r) => ({ vendor: r.vendor ?? null, amount: r.amount ?? null })) })),
    trips: trips.map((t) => ({ kind: "trip", id: t.id, person: t.driver?.name ?? null, date: t.date ?? null, km: t.km ?? null, amount: t.amount ?? null, purpose: t.purpose ?? null })),
  };
}

export interface ReimbursementArgs {
  kind: "claim" | "trip";
  id: string;
  /** For a claim: the total the person was shown; the backend refuses if the receipts changed since. */
  expectedTotal?: number;
  reason?: string;
}

const reimbursementPath = (args: ReimbursementArgs) => (args.kind === "trip" ? `/mileage/journeys/${encodeURIComponent(args.id)}` : `/expense-claims/${encodeURIComponent(args.id)}`);

/** Approve (the Reimbursements screen's Approve, without paying): the bill goes to QuickBooks/Xero. */
export async function approveReimbursement(accessToken: string, qbConnectionId: string, args: ReimbursementArgs): Promise<unknown> {
  if (!BACKEND_ID.test(args.id ?? "") || (args.kind !== "claim" && args.kind !== "trip")) return { success: false, message: "Unknown reimbursement. Call list_reimbursements_to_approve first." };
  await backend("POST", `${reimbursementPath(args)}/approve`, accessToken, qbConnectionId, args.kind === "claim" ? { expectedTotal: args.expectedTotal } : undefined);
  return { success: true, message: "Approved. It is now waiting to be paid." };
}

/** Before the Confirm button: the claimant sees the reason, so there must be one. */
export function checkRejectReimbursement(args: ReimbursementArgs): { success: false; needs: string[]; message: string } | null {
  return (args.reason ?? "").trim() ? null : { success: false, needs: ["reason"], message: "Ask the person why it is rejected: the claimant sees the reason." };
}

export async function rejectReimbursement(accessToken: string, qbConnectionId: string, args: ReimbursementArgs): Promise<unknown> {
  if (!BACKEND_ID.test(args.id ?? "") || (args.kind !== "claim" && args.kind !== "trip")) return { success: false, message: "Unknown reimbursement. Call list_reimbursements_to_approve first." };
  const missing = checkRejectReimbursement(args);
  if (missing) return missing;
  const reason = (args.reason ?? "").trim();
  await backend("POST", `${reimbursementPath(args)}/reject`, accessToken, qbConnectionId, { reason: reason.slice(0, 500) });
  return { success: true, message: "Rejected. The claimant sees your reason." };
}

// ── month end: prepayments ───────────────────────────────────────────────

type Prepayment = { _id?: string; displayStatus?: string; vendorName?: string | null; sourceRef?: string | null; total?: number; currency?: string | null; months?: number; startDate?: string; endDate?: string; pnlAccountName?: string | null };

export async function listPrepayments(accessToken: string, qbConnectionId: string, args: { status?: string }): Promise<unknown> {
  const data = await backend("GET", "/month-end/prepayments", accessToken, qbConnectionId);
  const want = typeof args.status === "string" ? args.status : "review";
  const list = (Array.isArray(data.prepayments) ? (data.prepayments as Prepayment[]) : []).filter((p) => want === "all" || p.displayStatus === want);
  return {
    prepayments: list.slice(0, LIST_MAX).map((p) => ({ id: p._id, vendor: p.vendorName ?? null, invoiceNumber: p.sourceRef ?? null, total: p.total ?? null, currency: p.currency ?? null, months: p.months ?? null, from: p.startDate ?? null, to: p.endDate ?? null, expenseAccount: p.pnlAccountName ?? null, status: p.displayStatus ?? null })),
  };
}

/** The Month-End screen's Publish: the monthly journals go to QuickBooks/Xero. */
export async function publishPrepayment(accessToken: string, qbConnectionId: string, args: { prepaymentId: string }): Promise<unknown> {
  if (!BACKEND_ID.test(args.prepaymentId ?? "")) return { success: false, message: "Unknown schedule. Call list_prepayments first." };
  await backend("POST", `/month-end/prepayments/${encodeURIComponent(args.prepaymentId)}/publish`, accessToken, qbConnectionId);
  return { success: true, message: "Published. The monthly journals are being posted." };
}

// ── team ─────────────────────────────────────────────────────────────────

type MembersData = { owner?: { userId?: { _id?: string; email?: string } }; members?: { _id?: string; userId?: { _id?: string; email?: string } | null; invitedEmail?: string; role?: string; isForwardingService?: boolean }[] };

/** The Team screen's Remove rules: only owners and admins; never the owner, never yourself; only the owner removes an admin. */
async function findRemovable(accessToken: string, qbConnectionId: string, args: { email: string }): Promise<{ refused: Record<string, unknown> } | { memberId: string }> {
  const email = (args.email ?? "").trim().toLowerCase();
  const no = (message: string, extra: Record<string, unknown> = {}) => ({ refused: { success: false, message, ...extra } });
  if (!email) return no("Ask which person to remove, by email.", { needs: ["email"] });
  const door = await caller(accessToken, qbConnectionId);
  if (!door) return no("You can't change this company's team.");
  if (door.connection.role !== "owner" && door.connection.role !== "admin") return no("Only the owner or an admin can remove someone from the team.");
  const data = (await backend("GET", `/qb-connections/${encodeURIComponent(qbConnectionId)}/members`, accessToken, qbConnectionId)) as MembersData;
  if (data.owner?.userId?.email?.toLowerCase() === email) return no("The owner can't be removed.");
  const member = (data.members ?? []).find((m) => !m.isForwardingService && (m.userId?.email ?? m.invitedEmail ?? "").toLowerCase() === email);
  if (!member?._id) return no("Nobody with that email is on this team.");
  if (member.userId?._id === door.caller.userId) return no("You can't remove yourself here. Leave the company from the Team page.");
  if (member.role === "admin" && door.connection.role !== "owner") return no("Only the owner can remove an admin.");
  return { memberId: member._id };
}

/** Before the Confirm button: the same rules, so a refusal never comes after a click. */
export async function checkRemoveTeamMember(accessToken: string, qbConnectionId: string, args: { email: string }): Promise<Record<string, unknown> | null> {
  const found = await findRemovable(accessToken, qbConnectionId, args);
  return "refused" in found ? found.refused : null;
}

export async function removeTeamMember(accessToken: string, qbConnectionId: string, args: { email: string }): Promise<unknown> {
  const found = await findRemovable(accessToken, qbConnectionId, args);
  if ("refused" in found) return found.refused;
  await backend("DELETE", `/qb-connections/${encodeURIComponent(qbConnectionId)}/members/${encodeURIComponent(found.memberId)}`, accessToken, qbConnectionId);
  return { success: true, message: "Removed. They no longer have access to this company." };
}

/** How many of these lines are on the company (before a Confirm step), with the screen's view check. */
export async function listBankLinesById(accessToken: string, qbConnectionId: string, ids: string[]): Promise<unknown> {
  const ctx = await bankContext(asRequest(accessToken, qbConnectionId), "view");
  if (ctx instanceof Response) return refusal(ctx);
  return { found: await ctx.db.txns.countDocuments({ qbConnectionId, _id: { $in: ids }, removedAt: null }) };
}
