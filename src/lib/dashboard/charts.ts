// SERVER-ONLY. The Dashboard charts (30 Nov, round 2). Each uses data ScanTrix
// already keeps, read in this request — no AI call, no call to QuickBooks/Xero:
//
//   bankWeeks — bank lines of the last 8 weeks by bank date: done vs still "To
//               review". Shows whether the team keeps up with the bank feed.
//   spend     — money out by GL account in the latest month that has any:
//               posted invoices (by invoice date) + bank lines a person coded
//               to an account (posted, or confirmed and waiting to post). Spans
//               invoices and bank; account names from the company's saved chart.
//   filledIn  — bank lines ScanTrix filled in by itself that a person then
//               posted: how many kept ScanTrix's account. Shows whether the
//               filled-in lines can be trusted.
import type { Filter } from "mongodb";

import type { Db } from "@/lib/bankFeeds/db";
import type { TxnDoc } from "@/lib/bankFeeds/schema";
import { accountNames } from "@/lib/bankFeeds/companyLists";
import { can, type CallerConnection } from "@/lib/bankFeeds/door";
import { canOpenPage } from "@/lib/pageAccess";

import type { BankWeek, DashboardCharts, SpendAccount } from "./cards";
import type { ListedInvoice } from "./pending";

export const CHART_WEEKS = 8;
const SPEND_ACCOUNTS = 5;
const STAFF_ROLES = ["owner", "admin", "accountant"];
const DAY_MS = 86_400_000;

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** The Monday of the week that holds `date` (UTC calendar days, as bank dates are). */
export function mondayOf(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return ymd(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
}

const isToReview = (t: { status: string; postingStatus: string | null }) =>
  t.status === "review" || (t.status === "ready" && t.postingStatus !== "posted" && t.postingStatus !== "processing");

export async function bankWeeks(db: Db, qbConnectionId: string, now = new Date()): Promise<BankWeek[]> {
  const thisWeek = mondayOf(ymd(now));
  const weeks = Array.from({ length: CHART_WEEKS }, (_, i) => ymd(new Date(new Date(`${thisWeek}T00:00:00Z`).getTime() - (CHART_WEEKS - 1 - i) * 7 * DAY_MS)));
  const lines = await db.txns
    .find({ qbConnectionId, removedAt: null, date: { $gte: weeks[0] } })
    .project<{ date: string; status: string; postingStatus: string | null }>({ _id: 0, date: 1, status: 1, postingStatus: 1 })
    .toArray();
  const byWeek = new Map(weeks.map((w) => [w, { weekStart: w, done: 0, toReview: 0 }]));
  for (const line of lines) {
    const week = byWeek.get(mondayOf(line.date));
    if (week) week[isToReview(line) ? "toReview" : "done"] += 1;
  }
  return [...byWeek.values()];
}

type SpendLine = { month: string; currency: string | null; accountId: string; amount: number };

/** An invoice's amounts by GL account, before tax: lines and extra charges, less discounts. */
export function invoiceSpend(inv: ListedInvoice): SpendLine[] {
  const x = inv.extractedData;
  const date = x?.invoiceDate || inv.createdAt;
  if (!x || !date) return [];
  const month = date.slice(0, 7);
  const fallback = x.glAccountId ?? null;
  const out: SpendLine[] = [];
  const add = (accountId: string | null | undefined, amount: unknown, sign: 1 | -1) => {
    const id = accountId || fallback;
    if (id && typeof amount === "number" && Number.isFinite(amount) && amount !== 0) out.push({ month, currency: x.currency ?? null, accountId: id, amount: sign * Math.abs(amount) });
  };
  for (const l of x.lineItems ?? []) add(l.glAccountId, l.amount, 1);
  for (const c of x.extraCharges ?? []) add(c.glAccountId, c.amount, 1);
  for (const d of x.discounts ?? []) add(d.glAccountId, d.amount, -1);
  return out;
}

const POSTED_INVOICE = new Set(["auto", "manual"]);

export async function spendByAccount(db: Db, qbConnectionId: string, invoices: ListedInvoice[], now = new Date()): Promise<NonNullable<DashboardCharts["spend"]>> {
  const thisMonth = ymd(now).slice(0, 7);
  // The latest month with spend is looked for in the last 13 months only: the chart never reads a company's whole history.
  const since = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1)));
  const bank = await db.txns
    .find({
      qbConnectionId,
      removedAt: null,
      date: { $gte: since },
      amountCents: { $lt: 0 },
      glAccountId: { $ne: null },
      matchedInvoiceId: null,
      transferAccountId: null,
      $or: [{ postingStatus: "posted", "posting.kind": "expense" }, { status: "ready", postingStatus: { $ne: "posted" } }],
    })
    .project<{ date: string; currency: string | null; glAccountId: string; amountCents: number }>({ _id: 0, date: 1, currency: 1, glAccountId: 1, amountCents: 1 })
    .toArray();
  const lines: SpendLine[] = [
    ...invoices.filter((inv) => POSTED_INVOICE.has(inv.postedStatus ?? "")).flatMap(invoiceSpend),
    ...bank.map((b) => ({ month: b.date.slice(0, 7), currency: b.currency, accountId: b.glAccountId, amount: -b.amountCents / 100 })),
  ].filter((l) => l.month <= thisMonth && l.month >= since.slice(0, 7));
  const month = lines.reduce<string | null>((latest, l) => (latest === null || l.month > latest ? l.month : latest), null);
  if (!month) return { month: null, currency: null, accounts: [], total: 0, otherCurrencyLines: 0 };
  const inMonth = lines.filter((l) => l.month === month);
  // One currency per chart: the one most lines use (amounts in two currencies don't add up).
  const counts = new Map<string, number>();
  for (const l of inMonth) counts.set(l.currency ?? "", (counts.get(l.currency ?? "") ?? 0) + 1);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const shown = inMonth.filter((l) => (l.currency ?? "") === currency);
  const byAccount = new Map<string, number>();
  for (const l of shown) byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? 0) + l.amount);
  const names = await accountNames(db, qbConnectionId);
  const sorted = [...byAccount.entries()].filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]);
  const round = (n: number) => Math.round(n * 100) / 100;
  const accounts: SpendAccount[] = sorted.slice(0, SPEND_ACCOUNTS).map(([id, amount]) => ({ id, name: names.get(id) ?? "Account not in your chart", amount: round(amount) }));
  const rest = sorted.slice(SPEND_ACCOUNTS).reduce((n, [, amount]) => n + amount, 0);
  if (rest > 0) accounts.push({ id: "other", name: `${sorted.length - SPEND_ACCOUNTS} other accounts`, amount: round(rest) });
  return { month, currency: currency || null, accounts, total: round(accounts.reduce((n, a) => n + a.amount, 0)), otherCurrencyLines: inMonth.length - shown.length };
}

export async function filledInLines(db: Db, qbConnectionId: string): Promise<{ posted: number; unchanged: number }> {
  const filter: Filter<TxnDoc> = { qbConnectionId, removedAt: null, "suggestion.autoCoded": true, $or: [{ postingStatus: "posted" }, { status: "ready" }] };
  // Counted by the database, not loaded: kept = the line's account is still the one ScanTrix filled in.
  const [posted, unchanged] = await Promise.all([
    db.txns.countDocuments(filter),
    db.txns.countDocuments({ ...filter, glAccountId: { $ne: null }, $expr: { $eq: ["$glAccountId", "$suggestion.glAccountId"] } }),
  ]);
  return { posted, unchanged };
}

/** Each chart this person may see; one that fails shows as missing data, never as an error for the page. */
export async function computeCharts(args: {
  db: Db | null;
  connection: Pick<CallerConnection, "id" | "role" | "pageAccess">;
  bankFeedsOn: boolean;
  invoices: () => Promise<ListedInvoice[]>;
  now?: Date;
}): Promise<DashboardCharts> {
  const { db, connection } = args;
  const page = (key: Parameters<typeof canOpenPage>[2]) => canOpenPage(connection.role, connection.pageAccess, key);
  const seesBank = Boolean(db) && args.bankFeedsOn && can(connection.role, "view") && page("bank-transactions");
  const seesSpend = Boolean(db) && STAFF_ROLES.includes(connection.role) && page("invoices");
  const safe = async <T,>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      console.error(`[dashboard] chart ${name}:`, (error as Error)?.message ?? "failed");
      return null;
    }
  };
  const [weeks, spend, filledIn] = await Promise.all([
    seesBank ? safe("bank", () => bankWeeks(db as Db, connection.id, args.now)) : null,
    seesSpend ? safe("spend", async () => spendByAccount(db as Db, connection.id, await args.invoices(), args.now)) : null,
    seesBank ? safe("filled-in", () => filledInLines(db as Db, connection.id)) : null,
  ]);
  return { bankWeeks: weeks, spend, filledIn };
}
