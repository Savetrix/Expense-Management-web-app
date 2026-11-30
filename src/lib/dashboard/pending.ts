// SERVER-ONLY. "Needs your attention" (30 Nov): what is waiting for the
// signed-in person in each feature, in one place. The Dashboard cards
// (GET /api/dashboard/summary) and the chat's get_pending_summary tool both
// call computePending, so the cards and the chat always give the same numbers.
//
// Each count uses the same rule as the feature's own screen, so a card's
// number is the number the person sees after clicking "Go":
//   invoices        — postedStatus "pending" (the Invoices "Pending review" filter)
//   bank            — the bank screen's "To review" tab (listView.ts tabOf)
//   reimbursements  — claims and trips waiting on this person's approval (the sidebar badge)
//   monthEnd        — prepayment schedules shown as "review" on the Month-End screen
import { SAVETRIX_API_BASE_URL, readBankConfig, readStoreConfig } from "@/lib/bankFeeds/config";
import { readyDb, type Db } from "@/lib/bankFeeds/db";
import { authorizeBank, can, type CallerConnection } from "@/lib/bankFeeds/door";
import { canOpenPage } from "@/lib/pageAccess";

import type { PendingCard, PendingKey } from "./cards";

export type { PendingCard, PendingKey } from "./cards";

export interface PendingSummary {
  cards: PendingCard[];
}

export const PENDING_HREF: Record<PendingKey, string> = {
  invoices: "/invoices?type=pending",
  bank: "/bank-transactions",
  reimbursements: "/reimbursements",
  monthEnd: "/month-end",
};

/** What the chat calls each count, so its answer reads like the cards. */
export const PENDING_LABEL: Record<PendingKey, string> = {
  invoices: "Invoices to review",
  bank: "Bank lines to post",
  reimbursements: "Reimbursements waiting for your approval",
  monthEnd: "Month-end schedules to review",
};

const STAFF_ROLES = ["owner", "admin", "accountant"];
const BACKEND_TIMEOUT_MS = 8_000;
const INVOICE_PAGE = 100;

/** The cards this person's role and pages allow, in display order. */
export function visibleCards(connection: Pick<CallerConnection, "role" | "pageAccess">, bankFeedsOn: boolean): PendingKey[] {
  const page = (key: Parameters<typeof canOpenPage>[2]) => canOpenPage(connection.role, connection.pageAccess, key);
  const out: PendingKey[] = [];
  if (page("invoices")) out.push("invoices");
  if (bankFeedsOn && can(connection.role, "view") && page("bank-transactions")) out.push("bank");
  if (page("expense-claims")) out.push("reimbursements");
  if (STAFF_ROLES.includes(connection.role) && page("month-end")) out.push("monthEnd");
  return out;
}

/** The bank screen's "To review" tab: not matched, transfer or excluded, and not posted or being posted. */
export function countBankToReview(db: Db, qbConnectionId: string): Promise<number> {
  return db.txns.countDocuments({
    qbConnectionId,
    removedAt: null,
    $or: [{ status: "review" }, { status: "ready", postingStatus: { $nin: ["posted", "processing"] } }],
  });
}

async function backendGet(path: string, accessToken: string, qbConnectionId: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${SAVETRIX_API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId, Accept: "application/json" },
    signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`backend ${res.status}`);
  const body = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
  return body?.data ?? {};
}

type InvoicePage = { invoices?: { postedStatus?: string }[]; pagination?: { totalPages?: number } };

/** Pending invoices. The backend ignores a status filter, so every page is read and counted, as the Invoices screen does. */
async function countPendingInvoices(accessToken: string, qbConnectionId: string): Promise<number> {
  const get = (page: number) => backendGet(`/invoices?page=${page}&limit=${INVOICE_PAGE}`, accessToken, qbConnectionId) as Promise<InvoicePage>;
  const first = await get(1);
  const pages = Math.max(1, Number(first.pagination?.totalPages) || 1);
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => get(i + 2)));
  return [first, ...rest].reduce((n, p) => n + (p.invoices ?? []).filter((inv) => inv.postedStatus === "pending").length, 0);
}

async function countAssignedClaims(accessToken: string, qbConnectionId: string): Promise<number> {
  const data = await backendGet("/expense-claims/summary", accessToken, qbConnectionId);
  return Number(data.assignedToMe) || 0;
}

async function countMonthEndReview(accessToken: string, qbConnectionId: string): Promise<number> {
  const data = await backendGet("/month-end/prepayments", accessToken, qbConnectionId);
  const list = Array.isArray(data.prepayments) ? (data.prepayments as { displayStatus?: string }[]) : [];
  return list.filter((p) => p.displayStatus === "review").length;
}

/**
 * Every visible card's count, read at the same time. One slow or failing
 * source shows as that card's error; it never holds up or hides the others.
 */
export async function computePending(args: {
  db: Db | null;
  accessToken: string;
  connection: Pick<CallerConnection, "id" | "role" | "pageAccess">;
  bankFeedsOn: boolean;
}): Promise<PendingSummary> {
  const { db, accessToken, connection } = args;
  const keys = visibleCards(connection, args.bankFeedsOn && db !== null);
  const counters: Record<PendingKey, () => Promise<number>> = {
    invoices: () => countPendingInvoices(accessToken, connection.id),
    bank: () => countBankToReview(db as Db, connection.id),
    reimbursements: () => countAssignedClaims(accessToken, connection.id),
    monthEnd: () => countMonthEndReview(accessToken, connection.id),
  };
  const cards = await Promise.all(
    keys.map(async (key): Promise<PendingCard> => {
      try {
        return { key, count: await counters[key](), error: null, href: PENDING_HREF[key] };
      } catch (error) {
        console.error(`[dashboard] pending ${key}:`, (error as Error)?.message ?? "failed");
        return { key, count: null, error: "Couldn't load this count.", href: PENDING_HREF[key] };
      }
    }),
  );
  return { cards };
}

/**
 * For the chat: the same summary, checked against the person's own role on
 * the company (the same door the Dashboard route uses).
 */
export async function pendingForChat(accessToken: string, qbConnectionId: string): Promise<{ items: { what: string; count: number | null; error: string | null; link: string }[] } | { error: string }> {
  const door = await authorizeBank(new Request("http://chat.local/", { headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId } }), "paperwork");
  if (!door.ok) return { error: door.error };
  const store = readStoreConfig();
  let db: Db | null = null;
  try {
    if (store) db = await readyDb(store.uri, store.dbName);
  } catch {
    db = null;
  }
  const bank = readBankConfig();
  const summary = await computePending({ db, accessToken, connection: door.connection, bankFeedsOn: bank.ok && bank.config.enabled });
  return { items: summary.cards.map((c) => ({ what: PENDING_LABEL[c.key], count: c.count, error: c.error, link: c.href })) };
}
