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
import { shownCurrencies } from "@/lib/bankFeeds/companyLists";
import { authorizeBank, can, staleNote, type CallerConnection } from "@/lib/bankFeeds/door";
import { canOpenPage } from "@/lib/pageAccess";

import { PENDING_ITEMS, type PendingCard, type PendingItem, type PendingKey } from "./cards";

export type { PendingCard, PendingItem, PendingKey } from "./cards";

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
  monthEnd: "Prepayment schedules to review (month end)",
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

/** The fields the Dashboard reads from the backend's invoice list. */
export interface ListedInvoice {
  _id?: string;
  postedStatus?: string;
  createdAt?: string;
  file?: { originalName?: string };
  extractedData?: {
    vendorName?: string;
    invoiceNumber?: string;
    invoiceDate?: string | null;
    totalAmount?: number;
    currency?: string;
    glAccountId?: string | null;
    lineItems?: { amount?: number; glAccountId?: string | null }[];
    extraCharges?: { amount?: number; glAccountId?: string | null }[];
    discounts?: { amount?: number; glAccountId?: string | null }[];
  };
}

type InvoicePage = { invoices?: ListedInvoice[]; pagination?: { totalPages?: number } };

const MAX_INVOICE_PAGES = 50;
const PAGES_AT_ONCE = 4;

/**
 * Every invoice of the company. The backend ignores a status filter, so every
 * page is read, as the Invoices screen does: a few pages at a time (not 30 at
 * once, which the backend refuses with 429), at most 50 pages, and an invoice
 * on two pages counted once (invoiceApi.ts does the same).
 */
export async function listInvoices(accessToken: string, qbConnectionId: string): Promise<ListedInvoice[]> {
  const get = (page: number) => backendGet(`/invoices?page=${page}&limit=${INVOICE_PAGE}`, accessToken, qbConnectionId) as Promise<InvoicePage>;
  const first = await get(1);
  const pages = Math.min(MAX_INVOICE_PAGES, Math.max(1, Number(first.pagination?.totalPages) || 1));
  const all = [...(first.invoices ?? [])];
  for (let page = 2; page <= pages; page += PAGES_AT_ONCE) {
    const batch = await Promise.all(Array.from({ length: Math.min(PAGES_AT_ONCE, pages - page + 1) }, (_, i) => get(page + i)));
    for (const p of batch) all.push(...(p.invoices ?? []));
  }
  const seen = new Set<string>();
  return all.filter((inv) => !inv._id || (seen.has(inv._id) ? false : (seen.add(inv._id), true)));
}

/** Read once per request, shared by the invoice row and the spend chart. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | null = null;
  return () => (promise ??= load());
}

const newestFirst = (a: string | null | undefined, b: string | null | undefined) => (b ?? "").localeCompare(a ?? "");

type Counted = { count: number; items: PendingItem[] };

async function pendingInvoices(invoices: () => Promise<ListedInvoice[]>): Promise<Counted> {
  const pending = (await invoices()).filter((inv) => inv.postedStatus === "pending").sort((a, b) => newestFirst(a.createdAt, b.createdAt));
  return {
    count: pending.length,
    items: pending.slice(0, PENDING_ITEMS).map((inv, i) => ({
      id: inv._id ?? `invoice-${i}`,
      title: inv.extractedData?.vendorName?.trim() || inv.file?.originalName || "Invoice",
      ref: inv.extractedData?.invoiceNumber ? `#${inv.extractedData.invoiceNumber}` : null,
      date: inv.extractedData?.invoiceDate ?? inv.createdAt ?? null,
      amount: typeof inv.extractedData?.totalAmount === "number" ? inv.extractedData.totalAmount : null,
      currency: inv.extractedData?.currency ?? null,
      href: inv._id ? `/invoices/${encodeURIComponent(inv._id)}/review` : PENDING_HREF.invoices,
    })),
  };
}

async function pendingBank(db: Db, qbConnectionId: string): Promise<Counted> {
  const [count, lines] = await Promise.all([
    countBankToReview(db, qbConnectionId),
    db.txns
      .find({ qbConnectionId, removedAt: null, $or: [{ status: "review" }, { status: "ready", postingStatus: { $nin: ["posted", "processing"] } }] })
      .project<{ _id: string; payee: string | null; merchantName: string | null; counterpartyName: string | null; description: string; amountCents: number; currency: string | null; accountLabel: string; date: string }>({ payee: 1, merchantName: 1, counterpartyName: 1, description: 1, amountCents: 1, currency: 1, accountLabel: 1, date: 1 })
      .sort({ date: -1, _id: 1 })
      .limit(PENDING_ITEMS)
      .toArray(),
  ]);
  const currencyOf = await shownCurrencies(db, qbConnectionId, lines);
  return {
    count,
    items: lines.map((l) => ({
      id: l._id,
      title: l.payee || l.merchantName || l.counterpartyName || l.description,
      ref: null,
      date: l.date,
      amount: l.amountCents / 100,
      currency: currencyOf(l),
      href: PENDING_HREF.bank,
    })),
  };
}

type Approvable = { id?: string; status?: string; approver?: { userId?: string } | null; createdAt?: string; currency?: string | null };
type Claim = Approvable & { claimant?: { name?: string }; total?: number; receipts?: unknown[] };
type Trip = Approvable & { driver?: { name?: string }; amount?: number; km?: number; date?: string };

async function pendingClaims(accessToken: string, qbConnectionId: string, userId: string | undefined): Promise<Counted> {
  const data = await backendGet("/expense-claims/summary", accessToken, qbConnectionId);
  const count = Number(data.assignedToMe) || 0;
  if (count === 0 || !userId) return { count, items: [] };
  // The items are extra: if a list can't be read, the row still shows its count.
  const waiting = (x: Approvable) => x.status === "awaiting_review" && x.approver?.userId === userId;
  const [claims, trips] = await Promise.all([
    backendGet("/expense-claims", accessToken, qbConnectionId).then((d) => (Array.isArray(d.claims) ? (d.claims as Claim[]) : []), () => []),
    backendGet("/mileage/journeys", accessToken, qbConnectionId).then((d) => (Array.isArray(d.journeys) ? (d.journeys as Trip[]) : []), () => []),
  ]);
  const items: PendingItem[] = [
    ...claims.filter(waiting).map((c, i) => ({
      id: c.id ?? `claim-${i}`,
      title: c.claimant?.name || "Expense claim",
      ref: Array.isArray(c.receipts) ? `${c.receipts.length} receipt${c.receipts.length === 1 ? "" : "s"}` : null,
      date: c.createdAt ?? null,
      amount: typeof c.total === "number" ? c.total : null,
      currency: c.currency ?? null,
      href: PENDING_HREF.reimbursements,
    })),
    ...trips.filter(waiting).map((t, i) => ({
      id: t.id ?? `trip-${i}`,
      title: t.driver?.name || "Business trip",
      ref: typeof t.km === "number" ? `${t.km} km` : null,
      date: t.date ?? t.createdAt ?? null,
      amount: typeof t.amount === "number" ? t.amount : null,
      currency: null,
      href: PENDING_HREF.reimbursements,
    })),
  ];
  return { count, items: items.sort((a, b) => newestFirst(a.date, b.date)).slice(0, PENDING_ITEMS) };
}

type Prepayment = { _id?: string; displayStatus?: string; vendorName?: string | null; sourceRef?: string | null; total?: number; currency?: string | null; months?: number; startDate?: string; createdAt?: string };

async function pendingPrepayments(accessToken: string, qbConnectionId: string): Promise<Counted> {
  const data = await backendGet("/month-end/prepayments", accessToken, qbConnectionId);
  const list = (Array.isArray(data.prepayments) ? (data.prepayments as Prepayment[]) : []).filter((p) => p.displayStatus === "review").sort((a, b) => newestFirst(a.createdAt, b.createdAt));
  return {
    count: list.length,
    items: list.slice(0, PENDING_ITEMS).map((p, i) => ({
      id: p._id ?? `prepayment-${i}`,
      title: p.vendorName || "Prepayment",
      ref: [p.sourceRef ? `#${p.sourceRef}` : null, p.months ? `${p.months} month${p.months === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ") || null,
      date: p.startDate ?? null,
      amount: typeof p.total === "number" ? p.total : null,
      currency: p.currency ?? null,
      href: PENDING_HREF.monthEnd,
    })),
  };
}

/**
 * Every visible row's count and its newest items, read at the same time. One
 * slow or failing source shows as that row's error; it never holds up or
 * hides the others.
 */
export async function computePending(args: {
  db: Db | null;
  accessToken: string;
  connection: Pick<CallerConnection, "id" | "role" | "pageAccess">;
  bankFeedsOn: boolean;
  /** The signed-in person: picks the reimbursements sent to them. */
  userId?: string;
  /** The company's invoices, when the caller reads them anyway (the spend chart). */
  invoices?: () => Promise<ListedInvoice[]>;
}): Promise<PendingSummary> {
  const { db, accessToken, connection } = args;
  const keys = visibleCards(connection, args.bankFeedsOn && db !== null);
  const invoices = args.invoices ?? once(() => listInvoices(accessToken, connection.id));
  const counters: Record<PendingKey, () => Promise<Counted>> = {
    invoices: () => pendingInvoices(invoices),
    bank: () => pendingBank(db as Db, connection.id),
    reimbursements: () => pendingClaims(accessToken, connection.id, args.userId),
    monthEnd: () => pendingPrepayments(accessToken, connection.id),
  };
  const cards = await Promise.all(
    keys.map(async (key): Promise<PendingCard> => {
      try {
        const { count, items } = await counters[key]();
        return { key, count, error: null, href: PENDING_HREF[key], items };
      } catch (error) {
        console.error(`[dashboard] pending ${key}:`, (error as Error)?.message ?? "failed");
        return { key, count: null, error: "Couldn't load this count.", href: PENDING_HREF[key], items: [] };
      }
    }),
  );
  return { cards };
}

/**
 * For the chat: the same summary, checked against the person's own role on
 * the company (the same door the Dashboard route uses).
 */
type ChatPendingItem = { title: string; ref: string | null; date: string | null; amount: number | null; currency: string | null };

export async function pendingForChat(accessToken: string, qbConnectionId: string): Promise<{ items: { what: string; count: number | null; error: string | null; link: string; newest: ChatPendingItem[] }[]; staleNote?: string; currencyNote?: string } | { error: string }> {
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
  const summary = await computePending({ db, accessToken, connection: door.connection, bankFeedsOn: bank.ok && bank.config.enabled, userId: door.caller.userId });
  const noCurrency = summary.cards.some((c) => c.items.some((i) => i.amount != null && !i.currency));
  return {
    staleNote: staleNote(door.connection),
    currencyNote: noCurrency ? "Some items have no known currency (currency: null). Show the amount without a currency; don't guess one." : undefined,
    items: summary.cards.map((c) => ({
      what: PENDING_LABEL[c.key],
      count: c.count,
      error: c.error,
      link: c.href,
      // No ids: the chat shows names, never database keys.
      newest: c.items.map(({ title, ref, date, amount, currency }) => ({ title, ref, date, amount, currency })),
    })),
  };
}
