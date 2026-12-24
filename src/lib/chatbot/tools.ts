// Retrieval tools for the chatbot — thin wrappers over the same Savetrix
// REST endpoints every other screen in this app calls, modeled directly on
// mcp/mcp-server/src/client/invoices.ts / vendors.ts. Each function takes
// (accessToken, qbConnectionId, args) as required, explicit parameters
// rather than reading them from anywhere ambient — see architecture doc
// §7.3: making qbConnectionId optional is how you accidentally serve one
// company's data as another's.
//
// Deliberately does NOT use src/lib/api.ts: that client is a singleton with
// a request interceptor reading a module-level qbConnectionId (see
// lib/qbConnection.ts) meant for one browser tab's one active session. This
// route handler serves concurrent requests from different users/companies,
// so headers must be attached per-request instead.
import axios from "axios";

import type { ExtractedData, InvoiceRecord } from "@/store/invoice/invoiceSlice";
import type { GLAccount, TaxCode, Vendor } from "@/store/quickBooks/quickBooksSlice";
import { getInvoiceStatus, getInvoiceTitle } from "@/lib/invoiceDisplay";
import { fetchRemainingPages, retryOn429 } from "@/lib/fetchAllPages";
import { ConsumedOperations, mintConsentTicket, verifyConsentTicket } from "./consent";
import { authorizeBank } from "@/lib/bankFeeds/door";
import { pendingForChat } from "@/lib/dashboard/pending";
import { CONTRIBUTOR_DEFAULT_PAGES } from "@/lib/pageAccess";
import {
  attachReceipt,
  checkRequestReceipt,
  codeBankLine,
  getBankLine,
  importBankStatement,
  LINE_ID,
  linkBankLineToLedgerEntry,
  listBankAccounts,
  markBankLineTransfer,
  matchBankLineToBill,
  notATransfer,
  readStatementRows,
  requestReceipt,
  restoreBankLine,
  syncBankAccount,
  type CodeBankLineArgs,
  type ImportStatementArgs,
  type RequestReceiptArgs,
  type TransferArgs,
} from "./bankTools";
import { describeChange, type PreviewLookups } from "./preview";
import { viaClaude, type ClaudeChannel } from "@/lib/bankFeeds/via";
import {
  approveReimbursement,
  checkPostBankLine,
  checkRejectReimbursement,
  checkRemoveTeamMember,
  excludeBankLine,
  listBankLines,
  listBankLinesById,
  listPrepayments,
  listReimbursementsToApprove,
  postBankLine,
  publishPrepayment,
  rejectReimbursement,
  removeTeamMember,
  type PostBankLineArgs,
  type ReimbursementArgs,
} from "./workTools";
import {
  toGLAccountChatContext,
  toInvoiceChatContext,
  toInvoiceDetailChatContext,
  toTaxCodeChatContext,
  toVendorChatContext,
  type GLAccountChatContext,
  type InvoiceChatContext,
  type InvoiceDetailChatContext,
  type TaxCodeChatContext,
  type VendorChatContext,
} from "./context";

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "https://api.savetrix.com/api";

const PAGE_LIMIT = 100;
// Caps how many records any single tool call can hand to the model — keeps
// token usage/cost bounded and doubles as part of the "no rate limiting"
// mitigation from architecture doc §7.11.
const MAX_RESULTS_RETURNED = 20;

// Ids that end up as URL PATH segments come from the model, which means they
// are ultimately influenced by OCR'd invoice text an outsider can author.
// Interpolating one raw is a path-traversal primitive: axios resolves the URL
// through WHATWG `URL`, which collapses dot segments, so an id of
// "../../users/me" escapes both `/invoices/` and the `/api` base and turns a
// scoped tool into arbitrary backend access under the caller's own token.
// encodeURIComponent alone is not enough — it leaves "." untouched — so the
// shape is validated first and the value encoded second.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

class UnsafeIdError extends Error {}

function pathSegment(value: string, field: string): string {
  if (!SAFE_ID.test(value)) {
    throw new UnsafeIdError(
      `Invalid ${field}. Ids must come from a prior tool result and contain only letters, digits, hyphens or underscores.`,
    );
  }
  return encodeURIComponent(value);
}

function savetrixGet<T>(
  path: string,
  accessToken: string,
  qbConnectionId: string,
  params?: Record<string, unknown>,
) {
  return axios.get<T>(path, {
    baseURL: BASE_URL,
    timeout: 30000,
    params,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-QB-Id": qbConnectionId,
    },
  });
}

// POST/PATCH/DELETE variants of savetrixGet — same per-request header
// injection, so write operations are scoped to the requesting user's
// company exactly like reads. Modeled on mcp/mcp-server/src/client/
// invoices.ts and vendors.ts, which call client.api.patch/post/delete with
// the same Bearer + X-QB-Id headers.
function savetrixPost<T>(path: string, body: unknown, accessToken: string, qbConnectionId: string) {
  return axios.post<T>(path, body, {
    baseURL: BASE_URL,
    timeout: 30000,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-QB-Id": qbConnectionId,
    },
  });
}

function savetrixPatch<T>(path: string, body: unknown, accessToken: string, qbConnectionId: string, timeout = 30000) {
  return axios.patch<T>(path, body, {
    baseURL: BASE_URL,
    timeout,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-QB-Id": qbConnectionId,
    },
  });
}

function savetrixDelete<T>(path: string, accessToken: string, qbConnectionId: string) {
  return axios.delete<T>(path, {
    baseURL: BASE_URL,
    timeout: 30000,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-QB-Id": qbConnectionId,
    },
  });
}

// Unwraps a write response the same way the read tools' `res.data?.data`
// convention does, then tries the resource-specific nested key the backend
// wraps single-record responses in (mirrors mcp/mcp-server/src/client/
// unwrap.ts's unwrapOne, and quickBooksSlice.ts's own
// `action.payload?.data?.vendor`-style reducers).
function unwrapWriteResult(raw: unknown, keys: string[]): unknown {
  const data = (raw as { data?: unknown })?.data ?? raw;
  if (data && typeof data === "object") {
    for (const key of keys) {
      const nested = (data as Record<string, unknown>)[key];
      if (nested !== undefined && nested !== null) return nested;
    }
  }
  return data;
}

// Destructive actions (post to QB, reject, deactivate) require confirm=true
// before they touch the backend. Mirrors mcp/mcp-server/src/tools/gates.ts's
// requireConfirm exactly — same contract, same shape of result — so the
// model gets a consistent "confirmation required" message whether it's
// talking to this in-app chatbot or the standalone MCP connector.
export interface ConfirmGateResult {
  ok: boolean;
  message?: string;
}

export function requireConfirm(args: { confirm?: boolean }, action: string): ConfirmGateResult {
  if (args.confirm !== true) {
    return {
      ok: false,
      message:
        `Action "${action}" modifies data and requires explicit confirmation. ` +
        "Describe exactly what you're about to do, get the user's explicit agreement, then call this again with confirm: true.",
    };
  }
  return { ok: true };
}

// Required-string-field guard for write tools. OpenAI's function-calling
// schema constrains what the model is TOLD to send, but nothing enforces it
// made it through intact — an empty/missing id here would otherwise become
// a literal "/invoices/undefined" request against the backend instead of a
// clear error. Checked before any network call.
function missingFields<T extends object>(args: T, required: (keyof T & string)[]): string[] {
  return required.filter((key) => {
    const value = args[key];
    return typeof value !== "string" || value.trim() === "";
  });
}

// Fetches every page of /invoices — the backend caps at limit=100/page (see
// getInvoices in src/store/invoice/invoiceApi.ts, the pattern this copies).
// Skipping this would make any "how many/how much" answer silently
// undercount once a company passes 100 invoices (architecture doc §7.4).
async function fetchAllInvoices(
  accessToken: string,
  qbConnectionId: string,
  status?: string,
): Promise<InvoiceRecord[]> {
  type InvoicesResponse = {
    data?: { invoices?: InvoiceRecord[]; pagination?: { totalPages?: number } };
  };

  // The backend filters on `postedStatus` and ignores `status`.
  const baseParams = { limit: PAGE_LIMIT, ...(status ? { postedStatus: status } : {}) };
  const first = await retryOn429(() => savetrixGet<InvoicesResponse>("/invoices", accessToken, qbConnectionId, { page: 1, ...baseParams }));
  const totalPages = first.data?.data?.pagination?.totalPages || 1;
  let invoices = first.data?.data?.invoices || [];

  // At most 50 pages, 4 at a time with a 429 retry (fetchAllPages.ts); an
  // invoice returned on two pages counts once, as in invoiceApi.ts.
  const pages = Math.min(totalPages, 50);
  const rest = await fetchRemainingPages(pages, (page) => savetrixGet<InvoicesResponse>("/invoices", accessToken, qbConnectionId, { page, ...baseParams }));
  for (const res of rest) invoices = invoices.concat(res.data?.data?.invoices || []);

  const seen = new Set<string>();
  // The backend ignores ?status=, so the status is checked here too.
  return invoices.filter(
    (invoice) => (!status || invoice.postedStatus === status) && (!invoice._id || (seen.has(invoice._id) ? false : (seen.add(invoice._id), true))),
  );
}

// "2026-01-31" parses as UTC midnight, so comparing an invoice timestamped
// later that day with `date > to` silently drops the whole final day of any
// range — "spend in January" quietly omitted January 31st. A date-only bound
// is therefore widened to the END of that day; a full timestamp is respected
// as given.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseRangeStart(value: string | undefined): Date | null {
  return value ? new Date(value) : null;
}

function parseRangeEnd(value: string | undefined): Date | null {
  if (!value) return null;
  return new Date(DATE_ONLY.test(value) ? `${value}T23:59:59.999Z` : value);
}

function withinRange(dateStr: string | undefined, from: Date | null, to: Date | null): boolean {
  if (!from && !to) return true;
  if (!dateStr) return false;
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return false;
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

// ── list_invoices ────────────────────────────────────────────────────────

export interface ListInvoicesArgs {
  status?: "pending" | "manual" | "auto" | "failed" | "processing";
  vendorName?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

export interface ListInvoicesResult {
  invoices: InvoiceChatContext[];
  totalMatched: number;
}

// The backend doesn't support vendorName/date filtering server-side, so
// these are applied in code after fetching, the same way
// src/lib/globalSearch.ts filters already-loaded lists in memory.
export async function listInvoices(
  accessToken: string,
  qbConnectionId: string,
  args: ListInvoicesArgs,
): Promise<ListInvoicesResult> {
  const invoices = await fetchAllInvoices(accessToken, qbConnectionId, args.status);
  const from = parseRangeStart(args.fromDate);
  const to = parseRangeEnd(args.toDate);
  const vendorQuery = args.vendorName?.trim().toLowerCase();

  const filtered = invoices.filter((invoice) => {
    if (vendorQuery) {
      const vendor = invoice.extractedData?.vendorName?.toLowerCase() || "";
      if (!vendor.includes(vendorQuery)) return false;
    }
    return withinRange(invoice.extractedData?.invoiceDate || invoice.createdAt, from, to);
  });

  const limit = Math.max(1, Math.min(args.limit ?? MAX_RESULTS_RETURNED, MAX_RESULTS_RETURNED));
  return {
    invoices: filtered.slice(0, limit).map(toInvoiceChatContext),
    totalMatched: filtered.length,
  };
}

// ── get_invoice_detail ───────────────────────────────────────────────────

export async function getInvoiceDetail(
  accessToken: string,
  qbConnectionId: string,
  args: { invoiceId: string },
): Promise<InvoiceDetailChatContext | { error: string }> {
  try {
    const res = await savetrixGet<{ data?: { invoice?: InvoiceRecord } | InvoiceRecord }>(
      `/invoices/${pathSegment(args.invoiceId, "invoiceId")}`,
      accessToken,
      qbConnectionId,
    );
    const payload = res.data?.data;
    const invoice =
      payload && typeof payload === "object" && "invoice" in payload
        ? (payload as { invoice?: InvoiceRecord }).invoice
        : (payload as InvoiceRecord | undefined);
    if (!invoice) return { error: "Invoice not found." };
    return toInvoiceDetailChatContext(invoice);
  } catch {
    return { error: "Could not fetch that invoice. It may not exist, or may belong to a different company." };
  }
}

// ── summarize_spend ──────────────────────────────────────────────────────

export interface SummarizeSpendArgs {
  groupBy: "vendor" | "month" | "status";
  fromDate?: string;
  toDate?: string;
  status?: "posted" | "all" | "pending" | "manual" | "auto" | "failed" | "processing";
}

export interface SpendGroup {
  key: string;
  totals: { currency: string; total: number; count: number }[];
}

// Computes sums/counts in TypeScript instead of handing the model a list of
// raw amounts to add up itself (LLMs are unreliable at exact arithmetic —
// architecture doc §7.5). Groups by currency within each key so USD and EUR
// invoices, e.g., are never silently summed together (§7.7), following the
// same pattern as src/lib/topVendors.ts.
export async function summarizeSpend(
  accessToken: string,
  qbConnectionId: string,
  args: SummarizeSpendArgs,
): Promise<{ status: string; groups: SpendGroup[]; notCounted?: { count: number; invoices: string[]; reason: string } }> {
  // Posted (auto + manual) by default, like the dashboard (topVendors.ts): a
  // failed duplicate or an unreviewed scan isn't spend (M-32). A by-status
  // breakdown keeps each status in its own group, so it counts them all.
  const status = args.status ?? (args.groupBy === "status" ? "all" : "posted");
  const invoices = (await fetchAllInvoices(accessToken, qbConnectionId, status === "posted" || status === "all" ? undefined : status))
    .filter((i) => status !== "posted" || i.postedStatus === "auto" || i.postedStatus === "manual");
  const from = parseRangeStart(args.fromDate);
  const to = parseRangeEnd(args.toDate);

  const inRange = invoices.filter((invoice) =>
    withinRange(invoice.extractedData?.invoiceDate || invoice.createdAt, from, to),
  );
  // 21 Dec: an invoice the scan gave no total is listed, never added as 0; one
  // with no currency takes its vendor's (an "Unknown" currency total helps nobody).
  const hasTotal = (i: InvoiceRecord) => Number.isFinite(i.extractedData?.totalAmount) && i.extractedData?.totalAmount !== 0;
  const vendorCurrency = new Map<string, string>();
  if (inRange.some((i) => hasTotal(i) && !i.extractedData?.currency)) {
    const res = await savetrixGet<{ data?: { vendors?: Vendor[] } }>("/quickbooks/vendors", accessToken, qbConnectionId).catch(() => null);
    for (const v of res?.data?.data?.vendors ?? []) {
      if (!v.currency) continue;
      vendorCurrency.set(`id:${v._id}`, v.currency);
      if (v.displayName) vendorCurrency.set(`name:${v.displayName.trim().toLowerCase()}`, v.currency);
    }
  }
  const currencyOf = (i: InvoiceRecord) =>
    i.extractedData?.currency ||
    (i.vendor?.vendorDbId ? vendorCurrency.get(`id:${i.vendor.vendorDbId}`) : undefined) ||
    vendorCurrency.get(`name:${(i.extractedData?.vendorName ?? "").trim().toLowerCase()}`);
  const skipped = inRange.filter((i) => !hasTotal(i) || !currencyOf(i));
  const filtered = inRange.filter((i) => hasTotal(i) && currencyOf(i));

  const groups = new Map<string, Map<string, { total: number; count: number }>>();

  for (const invoice of filtered) {
    let key: string;
    if (args.groupBy === "vendor") {
      key = invoice.extractedData?.vendorName?.trim() || "Unknown vendor";
    } else if (args.groupBy === "status") {
      key = getInvoiceStatus(invoice.postedStatus);
    } else {
      const dateStr = invoice.extractedData?.invoiceDate || invoice.createdAt;
      const date = dateStr ? new Date(dateStr) : null;
      key =
        date && !Number.isNaN(date.getTime())
          ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
          : "Unknown month";
    }

    const currency = currencyOf(invoice) as string;
    const amount = invoice.extractedData?.totalAmount as number;

    if (!groups.has(key)) groups.set(key, new Map());
    const currencyTotals = groups.get(key)!;
    const existing = currencyTotals.get(currency) || { total: 0, count: 0 };
    existing.total += amount;
    existing.count += 1;
    currencyTotals.set(currency, existing);
  }

  return {
    status,
    groups: [...groups.entries()].map(([key, currencyTotals]) => ({
      key,
      totals: [...currencyTotals.entries()].map(([currency, data]) => ({ currency, ...data })),
    })),
    ...(skipped.length > 0
      ? {
          notCounted: {
            count: skipped.length,
            // Status and date: a failed copy of a re-uploaded invoice otherwise reads like the counted one.
            invoices: skipped.slice(0, 10).map((i) => {
              const date = i.extractedData?.invoiceDate ? `invoice date ${i.extractedData.invoiceDate}` : i.createdAt ? `uploaded ${String(i.createdAt).slice(0, 10)}` : "no date";
              return `${getInvoiceTitle(i)} (${i.postedStatus ?? "unknown"}, ${date})`;
            }),
            reason: "The scan found no total or no currency on these, so they aren't in the totals. Check them on the Invoices screen.",
          },
        }
      : {}),
  };
}

// ── list_vendors / list_gl_accounts / list_tax_codes ────────────────────

export async function listVendors(
  accessToken: string,
  qbConnectionId: string,
  args: { status?: "active" | "inactive" },
): Promise<{ vendors: (VendorChatContext & { glAccount?: string; taxCode?: string })[]; totalMatched: number }> {
  const res = await savetrixGet<{ data?: { vendors?: Vendor[] } }>(
    "/quickbooks/vendors",
    accessToken,
    qbConnectionId,
    args.status === "inactive" ? { status: "inactive" } : undefined,
  );
  const vendors = res.data?.data?.vendors || [];
  const shown = vendors.slice(0, MAX_RESULTS_RETURNED).map(toVendorChatContext);
  // Names next to the ids (21 Dec, item 15). A list that can't be read only leaves the name out.
  const [gl, tax] = await Promise.all([
    shown.some((v) => v.glAccountId) ? listGLAccounts(accessToken, qbConnectionId).catch(() => null) : null,
    shown.some((v) => v.taxCodeId) ? listTaxCodes(accessToken, qbConnectionId).catch(() => null) : null,
  ]);
  const glName = new Map((gl?.accounts ?? []).map((a) => [a.id, a.name]));
  const taxName = new Map((tax?.taxCodes ?? []).map((t) => [t.id, t.name]));
  // totalMatched carries the real count: only the first 20 rows are sent, and
  // without it "how many vendors do I have?" was answered with 20.
  return {
    vendors: shown.map((v) => ({ ...v, glAccount: v.glAccountId ? glName.get(v.glAccountId) : undefined, taxCode: v.taxCodeId ? taxName.get(v.taxCodeId) : undefined })),
    totalMatched: vendors.length,
  };
}

// A chart can have hundreds of accounts: the model searches by name, so the
// account a person names is always in the answer.
const GL_LIST_MAX = 200;

export async function listGLAccounts(
  accessToken: string,
  qbConnectionId: string,
  args: { search?: string } = {},
): Promise<{ accounts: GLAccountChatContext[]; totalMatched: number }> {
  const res = await savetrixGet<{ data?: { accounts?: GLAccount[] } }>(
    "/quickbooks/accounts",
    accessToken,
    qbConnectionId,
  );
  const search = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
  const accounts = (res.data?.data?.accounts || []).filter((a) => !search || (a.name ?? "").toLowerCase().includes(search));
  return { accounts: accounts.slice(0, GL_LIST_MAX).map(toGLAccountChatContext), totalMatched: accounts.length };
}

export async function listTaxCodes(
  accessToken: string,
  qbConnectionId: string,
): Promise<{ taxCodes: TaxCodeChatContext[]; totalMatched: number }> {
  // /quickbooks/taxcodes wraps its payload as data.items, not data.taxCodes —
  // see quickBooksApi.ts's fetchQuickBooksTaxCodes comment. Fall back across
  // every shape that's been observed, same as that thunk.
  const res = await savetrixGet<{ data?: unknown }>("/quickbooks/taxcodes", accessToken, qbConnectionId);
  const payload = res.data?.data as
    | { items?: TaxCode[]; taxCodes?: TaxCode[]; taxcodes?: TaxCode[] }
    | TaxCode[]
    | undefined;
  const items: TaxCode[] = Array.isArray(payload)
    ? payload
    : payload?.items || payload?.taxCodes || payload?.taxcodes || [];
  return { taxCodes: items.slice(0, MAX_RESULTS_RETURNED).map(toTaxCodeChatContext), totalMatched: items.length };
}

// ── Write: Invoice ───────────────────────────────────────────────────────

export interface UpdateInvoiceArgs {
  invoiceId: string;
  extractedData: Partial<ExtractedData>;
}

// PATCH /invoices/:id — updates the extracted data on an invoice (vendor,
// amount, GL account, tax code, line items, dates, etc.) without posting it.
// Mirrors mcp/mcp-server/src/client/invoices.ts's updateInvoiceExtractedData
// and src/store/invoice/invoiceApi.ts's updateInvoiceExtractedData thunk.
export async function updateInvoice(
  accessToken: string,
  qbConnectionId: string,
  args: UpdateInvoiceArgs,
): Promise<unknown> {
  const missing = missingFields(args, ["invoiceId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const res = await savetrixPatch(
    `/invoices/${pathSegment(args.invoiceId, "invoiceId")}`,
    { extractedData: args.extractedData },
    accessToken,
    qbConnectionId,
  );
  const invoice = unwrapWriteResult(res.data, ["invoice"]);
  return isInvoiceRecord(invoice) ? toInvoiceDetailChatContext(invoice) : { success: true };
}

export interface PostInvoiceToQbArgs {
  invoiceId: string;
  vendorId: string;
  extractedData: Partial<ExtractedData>;
  confirm: boolean;
}

// Concurrent-post lock, mirroring the postInvoiceToQuickBooks thunk in
// src/store/invoice/invoiceApi.ts: two posts of the same invoice in flight at
// once both pass the idempotency preflight before either commits, and the
// second PATCH creates a duplicate bill.
//
// Scope, precisely: this module runs SERVER-side in the /api/chat route, so it
// is a different process from the browser's copy and the two cannot see each
// other — this does NOT stop the review page and the chatbot racing. It is
// also per-instance, so it does not span Vercel's instance fan-out. It closes
// the same-instance repeat, and the preflight above plus the backend remain
// the real defences.
const postingInFlight = new Set<string>();

// PATCH /invoices/:id with vendorId + postedStatus:"manual" — sends an
// approved invoice into QuickBooks. Destructive: requires confirm=true.
// Mirrors mcp/mcp-server/src/client/invoices.ts's postInvoiceToQuickBooks and
// src/store/invoice/invoiceApi.ts's postInvoiceToQuickBooks thunk.
export async function postInvoiceToQuickBooks(
  accessToken: string,
  qbConnectionId: string,
  args: PostInvoiceToQbArgs,
): Promise<unknown> {
  const gate = requireConfirm(args, "post invoice to the accounting software");
  if (!gate.ok) return { success: false, message: gate.message, confirmationRequired: true };
  const missing = missingFields(args, ["invoiceId", "vendorId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  if (postingInFlight.has(args.invoiceId)) {
    return { success: false, message: "That invoice is already being posted to the accounting software — not posting it again." };
  }
  postingInFlight.add(args.invoiceId);

  try {
    // Idempotency guard — same reasoning as the invoiceApi.ts thunk. The scan
    // pipeline is not transactional, so an invoice can carry a billId / terminal
    // posted status while the model still sees it as "pending" from an earlier
    // fetch. Re-posting creates a duplicate bill in QuickBooks (the exact bug
    // the tools.ts:847 comment calls out), so fetch current state first and
    // refuse when the bill already exists.
    try {
      const preflight = await savetrixGet<{ data?: { invoice?: InvoiceRecord } | InvoiceRecord }>(
        `/invoices/${pathSegment(args.invoiceId, "invoiceId")}`,
        accessToken,
        qbConnectionId,
      );
      const payload = preflight.data?.data;
      const invoice =
        payload && typeof payload === "object" && "invoice" in payload
          ? (payload as { invoice?: InvoiceRecord }).invoice
          : (payload as InvoiceRecord | undefined);

      if (invoice) {
        const alreadyPosted =
          invoice.postedStatus === "auto" ||
          invoice.postedStatus === "manual" ||
          Boolean(invoice.quickbooks?.billId);
        if (alreadyPosted) {
          return {
            success: false,
            message: `Invoice ${args.invoiceId} is already posted to the accounting software${invoice.quickbooks?.billId ? ` (bill #${invoice.quickbooks.billId})` : ""}. Refusing to post again so no duplicate bill is created.`,
          };
        }
      }
    } catch {
      // Preflight fetch failed — fall through and let the PATCH itself surface
      // the real error rather than blocking a legitimate first post.
    }

    const res = await savetrixPatch(
      `/invoices/${pathSegment(args.invoiceId, "invoiceId")}`,
      { vendorId: args.vendorId, postedStatus: "manual", extractedData: args.extractedData },
      accessToken,
      qbConnectionId,
      90_000, // 90 s, as the review page: a bill with a large attachment can outlast 30 s.
    );
    const invoice = unwrapWriteResult(res.data, ["invoice"]);
    return isInvoiceRecord(invoice) ? toInvoiceDetailChatContext(invoice) : { success: true };
  } finally {
    postingInFlight.delete(args.invoiceId);
  }
}

export interface RejectInvoiceArgs {
  invoiceId: string;
  reason?: string;
  confirm: boolean;
}

// PATCH /invoices/:id with postedStatus:"failed" — rejects an invoice
// (duplicate, bad scan, etc). Destructive: requires confirm=true. Mirrors
// mcp/mcp-server/src/client/invoices.ts's rejectInvoice and
// src/store/invoice/invoiceApi.ts's rejectInvoice thunk.
export async function rejectInvoice(
  accessToken: string,
  qbConnectionId: string,
  args: RejectInvoiceArgs,
): Promise<unknown> {
  const gate = requireConfirm(args, "reject invoice");
  if (!gate.ok) return { success: false, message: gate.message, confirmationRequired: true };
  const missing = missingFields(args, ["invoiceId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const res = await savetrixPatch(
    `/invoices/${pathSegment(args.invoiceId, "invoiceId")}`,
    { postedStatus: "failed", ...(args.reason ? { reason: args.reason } : {}) },
    accessToken,
    qbConnectionId,
  );
  const invoice = unwrapWriteResult(res.data, ["invoice"]);
  return isInvoiceRecord(invoice) ? toInvoiceDetailChatContext(invoice) : { success: true };
}

// ── Write: Vendor ────────────────────────────────────────────────────────

export interface CreateVendorArgs {
  displayName: string;
  currency: string;
  glAccountId: string;
  email?: string;
  phone?: string;
  address?: string;
  taxCodeId?: string;
}

// POST /quickbooks/vendors — creates a new vendor in QuickBooks. Mirrors
// mcp/mcp-server/src/client/vendors.ts's createVendor and
// src/store/quickBooks/quickBooksApi.ts's createQuickBooksVendor thunk.
//
// glAccountId is required here even though the backend field itself accepts
// an empty string on the wire — the *business* rule that every vendor needs
// a default GL account is enforced client-side in the human UI
// (VendorsContent.tsx's required-field gate on the create form), not by the
// backend rejecting "". Validating it here, before the POST, means the model
// finds out it needs to ask the user which GL account to use instead of
// discovering that only after a live backend error round-trip.
export async function createVendor(
  accessToken: string,
  qbConnectionId: string,
  args: CreateVendorArgs,
): Promise<unknown> {
  const missing = missingFields(args, ["displayName", "currency", "glAccountId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const res = await savetrixPost(
    "/quickbooks/vendors",
    {
      displayName: args.displayName,
      currency: args.currency,
      glAccountId: args.glAccountId,
      taxCodeId: args.taxCodeId ?? "",
      ...(args.email ? { email: args.email } : {}),
      ...(args.phone ? { phone: args.phone } : {}),
      ...(args.address ? { address: args.address } : {}),
    },
    accessToken,
    qbConnectionId,
  );
  const vendor = unwrapWriteResult(res.data, ["vendor"]);
  return isVendor(vendor) ? toVendorChatContext(vendor) : { success: true };
}

export interface UpdateVendorArgs {
  vendorId: string;
  displayName?: string;
  currency?: string;
  email?: string;
  phone?: string;
  address?: string;
  glAccountId?: string;
  taxCodeId?: string;
}

// PATCH /quickbooks/vendors/:id — updates a vendor's details. Mirrors
// mcp/mcp-server/src/client/vendors.ts's updateVendor and
// src/store/quickBooks/quickBooksApi.ts's updateQuickBooksVendor thunk.
export async function updateVendor(
  accessToken: string,
  qbConnectionId: string,
  args: UpdateVendorArgs,
): Promise<unknown> {
  const missing = missingFields(args, ["vendorId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const { vendorId, ...fields } = args;
  const body: Record<string, string> = {};
  for (const key of ["displayName", "currency", "email", "phone", "address", "glAccountId", "taxCodeId"] as const) {
    if (fields[key] !== undefined) body[key] = fields[key] as string;
  }
  const res = await savetrixPatch(`/quickbooks/vendors/${pathSegment(vendorId, "vendorId")}`, body, accessToken, qbConnectionId);
  const vendor = unwrapWriteResult(res.data, ["vendor"]);
  return isVendor(vendor) ? toVendorChatContext(vendor) : { success: true };
}

export interface DeactivateVendorArgs {
  vendorId: string;
  confirm: boolean;
}

// DELETE /quickbooks/vendors/:id — deactivates a vendor (hidden, not
// destroyed — see reactivateVendor below). Destructive: requires
// confirm=true. Mirrors mcp/mcp-server/src/client/vendors.ts's
// deactivateVendor and src/store/quickBooks/quickBooksApi.ts's
// deleteQuickBooksVendor thunk.
export async function deactivateVendor(
  accessToken: string,
  qbConnectionId: string,
  args: DeactivateVendorArgs,
): Promise<unknown> {
  const gate = requireConfirm(args, "deactivate vendor");
  if (!gate.ok) return { success: false, message: gate.message, confirmationRequired: true };
  const missing = missingFields(args, ["vendorId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  await savetrixDelete(`/quickbooks/vendors/${pathSegment(args.vendorId, "vendorId")}`, accessToken, qbConnectionId);
  return { success: true, vendorId: args.vendorId, status: "inactive" };
}

export interface ReactivateVendorArgs {
  vendorId: string;
}

// POST /quickbooks/vendors/:id/reactivate — brings back a deactivated
// vendor. Mirrors mcp/mcp-server/src/client/vendors.ts's reactivateVendor
// and src/store/quickBooks/quickBooksApi.ts's reactivateQuickBooksVendor
// thunk.
export async function reactivateVendor(
  accessToken: string,
  qbConnectionId: string,
  args: ReactivateVendorArgs,
): Promise<unknown> {
  const missing = missingFields(args, ["vendorId"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const res = await savetrixPost(`/quickbooks/vendors/${pathSegment(args.vendorId, "vendorId")}/reactivate`, {}, accessToken, qbConnectionId);
  const vendor = unwrapWriteResult(res.data, ["vendor"]);
  return isVendor(vendor) ? toVendorChatContext(vendor) : { success: true, vendorId: args.vendorId, status: "active" };
}

// ── Write: GL Account ────────────────────────────────────────────────────

export interface CreateGLAccountArgs {
  name: string;
  accountType: string;
  accountSubType?: string;
  /** Account code — required by Xero, ignored by QuickBooks. */
  code?: string;
}

// POST /quickbooks/accounts — creates a new GL account in the connected
// company's accounting software (QuickBooks or Xero).
// Mirrors mcp/mcp-server/src/client/accounts.ts's createAccount and
// src/store/quickBooks/quickBooksApi.ts's createQuickBooksAccount thunk.
export async function createGLAccount(
  accessToken: string,
  qbConnectionId: string,
  args: CreateGLAccountArgs,
): Promise<unknown> {
  const missing = missingFields(args, ["name", "accountType"]);
  if (missing.length) return { success: false, message: `Missing required field(s): ${missing.join(", ")}.` };

  const res = await savetrixPost(
    "/quickbooks/accounts",
    {
      name: args.name,
      accountType: args.accountType,
      ...(args.accountSubType ? { accountSubType: args.accountSubType } : {}),
      ...(args.code ? { code: args.code } : {}),
    },
    accessToken,
    qbConnectionId,
  );
  const account = unwrapWriteResult(res.data, ["account"]);
  return isGLAccount(account) ? toGLAccountChatContext(account) : { success: true };
}

// The sync endpoints answer with a counts summary, but nothing guaranteed
// that — if the backend also echoes the synced records, returning its payload
// verbatim would forward raw GLAccount/TaxCode rows (qbConnectionId, realmId,
// qbAccountId, isDeleted) to the model, which is exactly what context.ts
// exists to prevent. Allow-list the scalar counters instead of trusting the
// shape (architecture doc §4.5).
const SYNC_COUNT_KEYS = ["synced", "added", "updated", "removed", "deactivated", "total"] as const;

function toSyncSummary(raw: unknown): Record<string, number | string> {
  if (!raw || typeof raw !== "object") return { success: "ok" };
  const source = raw as Record<string, unknown>;
  const summary: Record<string, number | string> = {};
  for (const key of SYNC_COUNT_KEYS) {
    if (typeof source[key] === "number") summary[key] = source[key] as number;
  }
  if (typeof source.message === "string") summary.message = source.message;
  return Object.keys(summary).length ? summary : { success: "ok" };
}

// POST /quickbooks/accounts/sync — pulls the latest GL accounts from
// QuickBooks into the app's own store. Non-destructive (no data lost), so no
// confirm gate. Not in the standalone MCP connector's public tool set today,
// but mirrors savetrix_account_sync there for parity.
export async function syncGLAccounts(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const res = await savetrixPost("/quickbooks/accounts/sync", {}, accessToken, qbConnectionId);
  return toSyncSummary(unwrapWriteResult(res.data, []));
}

// POST /quickbooks/taxcodes/sync — pulls the latest tax codes from
// QuickBooks into the app's own store. Non-destructive. Mirrors
// savetrix_taxcode_sync in the standalone MCP connector.
export async function syncTaxCodes(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const res = await savetrixPost("/quickbooks/taxcodes/sync", {}, accessToken, qbConnectionId);
  return toSyncSummary(unwrapWriteResult(res.data, []));
}

// Type guards gate which shrink-to-chat-context mapper applies to a write
// response — see architecture doc §4.5/§7.6. A write response's exact shape
// varies by endpoint and isn't independently verified against a live
// backend here, so these fall back to a minimal {success:true} rather than
// risk forwarding an unshrunk raw record if the shape doesn't match.
function isInvoiceRecord(value: unknown): value is InvoiceRecord {
  return Boolean(value) && typeof value === "object" && typeof (value as InvoiceRecord)._id === "string";
}

function isVendor(value: unknown): value is Vendor {
  return Boolean(value) && typeof value === "object" && typeof (value as Vendor)._id === "string";
}

function isGLAccount(value: unknown): value is GLAccount {
  return Boolean(value) && typeof value === "object" && typeof (value as GLAccount)._id === "string";
}

// ── get_pending_summary ─────────────────────────────────────────────────
// "What's pending?" (30 Nov): the same counts as the Dashboard's "Needs your
// attention" cards (src/lib/dashboard/pending.ts), for this person's role.

export async function getPendingSummary(accessToken: string, qbConnectionId: string): Promise<unknown> {
  return pendingForChat(accessToken, qbConnectionId);
}

// ── get_my_profile / list_team_members (30 Nov, chat brief) ─────────────
// "What is my name?" — the chat now knows who it is talking to. Both read the
// Team screen's own list (GET /qb-connections/:id/members) with the person's
// own token; the plan is their own (GET /subscription). Read only: the chat
// never changes payment or plan. No ids go back to the model.

type MemberUser = { _id?: string; firstName?: string; lastName?: string; email?: string } | null | undefined;
type MembersResponse = { data?: { owner?: { userId?: MemberUser }; members?: { userId?: MemberUser; invitedEmail?: string; role?: string; inviteStatus?: string; isForwardingService?: boolean }[] } };

const fullName = (u: MemberUser) => [u?.firstName, u?.lastName].filter(Boolean).join(" ").trim();

async function readMembers(accessToken: string, qbConnectionId: string) {
  const res = await savetrixGet<MembersResponse>(`/qb-connections/${pathSegment(qbConnectionId, "qbConnectionId")}/members`, accessToken, qbConnectionId);
  const owner = res.data?.data?.owner?.userId;
  const members = res.data?.data?.members ?? [];
  return [
    ...(owner ? [{ user: owner, email: owner.email ?? null, role: "owner", status: "active" }] : []),
    // The email-forwarding service account isn't a person (the Team screen hides it too).
    ...members
      .filter((m) => !m.isForwardingService)
      .map((m) => ({ user: m.userId, email: m.userId?.email ?? m.invitedEmail ?? null, role: m.role ?? "member", status: m.inviteStatus === "accepted" ? "active" : "invited" })),
  ];
}

const isTrial = (p: { planName?: string; status?: string }) => /trial/i.test(p.planName ?? "") || /trial/i.test(p.status ?? "");

export async function getMyProfile(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const door = await authorizeBank(new Request("http://chat.local/", { headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId } }), "paperwork");
  if (!door.ok) return { error: door.error };
  const [members, plan] = await Promise.all([
    readMembers(accessToken, qbConnectionId).catch(() => null),
    savetrixGet<{ data?: { planName?: string; status?: string; trialEndsAt?: string | null } }>("/subscription", accessToken, qbConnectionId)
      .then((r) => r.data?.data ?? null)
      .catch(() => null),
  ]);
  const me = members?.find((m) => m.user?._id === door.caller.userId);
  return {
    name: fullName(me?.user) || null,
    email: me?.email ?? null,
    company: door.connection.name,
    roleOnThisCompany: door.connection.role,
    accountingSoftware: door.connection.providerName,
    // A trial date only on a trial: a paid plan keeps its old trial date in the data (21 Dec).
    plan: plan ? { name: plan.planName ?? null, status: plan.status ?? null, ...(isTrial(plan) ? { trialEndsAt: plan.trialEndsAt ?? null } : {}) } : null,
    note: "To change your name, email or password, open your Profile page. Plans are changed on the Plans page, not in the chat.",
  };
}

export async function listTeamMembers(accessToken: string, qbConnectionId: string): Promise<unknown> {
  const members = await readMembers(accessToken, qbConnectionId);
  return {
    count: members.length,
    members: members.map((m) => ({ name: fullName(m.user) || null, email: m.email, role: m.role, status: m.status })),
  };
}

// ── invite_team_member ──────────────────────────────────────────────────
// Same request and rules as the Team screen's invite (inviteQBMember,
// TeamMembersContentV2): owners and admins invite; only the owner invites an
// admin. The backend takes the email and role only; the name is used in the
// chat's confirmation and reply.

export const INVITE_ROLES = ["admin", "accountant", "contributor"] as const;
export interface InviteTeamMemberArgs {
  name: string;
  email: string;
  role?: (typeof INVITE_ROLES)[number];
  confirm?: boolean;
}
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Checked BEFORE the confirmation gate in callTool: a missing name or email,
 * or a role this person can't grant, is asked for or refused first, so nobody
 * is asked to confirm an invite that can't go out. null = fine to ask.
 */
export async function checkInvite(accessToken: string, qbConnectionId: string, args: InviteTeamMemberArgs): Promise<{ success: false; message: string; needs?: string[] } | null> {
  const missing = missingFields(args, ["name", "email"]);
  if (missing.length) {
    return { success: false, needs: missing, message: `Ask the person for the team member's ${missing.join(" and ")}, then call this tool again. Never guess it.` };
  }
  if (!EMAIL_SHAPE.test(args.email.trim())) return { success: false, message: "That email address doesn't look complete. Ask the person to check it." };
  const role = args.role ?? "accountant";
  if (!(INVITE_ROLES as readonly string[]).includes(role)) return { success: false, message: "The role must be admin, accountant or contributor." };
  const door = await authorizeBank(new Request("http://chat.local/", { headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId } }), "paperwork");
  if (!door.ok) return { success: false, message: door.error };
  const mine = door.connection.role;
  if (mine !== "owner" && mine !== "admin") return { success: false, message: `Only an owner or admin of ${door.connection.name} can invite team members.` };
  if (role === "admin" && mine !== "owner") return { success: false, message: "Only the owner can invite another admin." };
  return null;
}

export async function inviteTeamMember(accessToken: string, qbConnectionId: string, args: InviteTeamMemberArgs): Promise<unknown> {
  const refused = await checkInvite(accessToken, qbConnectionId, args);
  if (refused) return refused;
  const role = args.role ?? "accountant";
  const email = args.email.trim();
  // A contributor gets the Team screen's default pages; no list would mean every page (pageAccess.ts).
  const body = role === "contributor" ? { email, role, pageAccess: [...CONTRIBUTOR_DEFAULT_PAGES] } : { email, role };
  await savetrixPost(`/qb-connections/${pathSegment(qbConnectionId, "qbConnectionId")}/members`, body, accessToken, qbConnectionId);
  return {
    success: true,
    name: args.name.trim(),
    email,
    role,
    note: "The invite went to this email. ScanTrix doesn't keep the name yet: the person adds it when they accept.",
  };
}

// ── dispatcher ───────────────────────────────────────────────────────────

export const TOOL_NAMES = [
  "list_invoices",
  "get_invoice_detail",
  "summarize_spend",
  "list_vendors",
  "list_gl_accounts",
  "list_tax_codes",
  // ── write tools ──────────────────────────────────────────────────────────
  "update_invoice",
  "post_invoice_to_qb",
  "reject_invoice",
  "create_vendor",
  "update_vendor",
  "deactivate_vendor",
  "reactivate_vendor",
  "create_gl_account",
  "sync_accounts",
  "sync_tax_codes",
  "invite_team_member",
  // ── read (30 Nov) ───────────────────────────────────────────────────────
  "get_pending_summary",
  "get_my_profile",
  "list_team_members",
  // ── the other screens' work (30 Nov, chat step 3) ────────────────────
  "list_bank_lines",
  "list_reimbursements_to_approve",
  "list_prepayments",
  "post_bank_line",
  "exclude_bank_line",
  "approve_reimbursement",
  "reject_reimbursement",
  "publish_prepayment",
  "remove_team_member",
  // ── the rest of the Bank screen (17 Dec: chat and MCP alike) ─────────
  "get_bank_line",
  "list_bank_accounts",
  "code_bank_line",
  "restore_bank_line",
  "match_bank_line_to_bill",
  "mark_bank_line_transfer",
  "not_a_transfer",
  "link_bank_line_to_ledger_entry",
  "request_receipt",
  "attach_receipt",
  "sync_bank_account",
  "import_bank_statement",
] as const;

/** Tools that change something: each success writes an audit event (CallToolOptions.audit). */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "update_invoice",
  "post_invoice_to_qb",
  "reject_invoice",
  "create_vendor",
  "update_vendor",
  "deactivate_vendor",
  "reactivate_vendor",
  "create_gl_account",
  "sync_accounts",
  "sync_tax_codes",
  "invite_team_member",
  "post_bank_line",
  "exclude_bank_line",
  "approve_reimbursement",
  "reject_reimbursement",
  "publish_prepayment",
  "remove_team_member",
  "code_bank_line",
  "restore_bank_line",
  "match_bank_line_to_bill",
  "mark_bank_line_transfer",
  "not_a_transfer",
  "link_bank_line_to_ledger_entry",
  "request_receipt",
  "import_bank_statement",
  "sync_bank_account",
]);

export type ToolName = (typeof TOOL_NAMES)[number];

// What a person reads when a tool fails (17 Dec: friendly errors, never raw
// ones). The backend's own words are kept when they are a short, plain
// sentence ("Vendor with this email already exists" helps far more than
// "failed"); anything that looks like internals (keys, stack traces, network
// codes, HTML) is replaced by a plain sentence and kept in the server log only.
const RAW_ERROR = /sk-[a-z0-9]|api[ _-]?key|bearer|token|stack|\bat \S+ \(|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|<\/?[a-z]+>|mongo|axios|status code|request failed|undefined|null|cannot read|is not a function|internal server error|pipeline failed/i;

export function friendlyError(error: unknown): string {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  const data = axios.isAxiosError(error) ? (error.response?.data as { message?: unknown; error?: unknown } | undefined) : undefined;
  const said = typeof data?.message === "string" ? data.message : typeof data?.error === "string" ? data.error : !axios.isAxiosError(error) && error instanceof Error ? error.message : "";
  const plain = said.trim();
  if (plain && plain.length <= 180 && !RAW_ERROR.test(plain) && (status === undefined || status < 500)) return plain;
  if (status === 401) return "Your sign-in has expired. Sign in to ScanTrix again.";
  if (status === 403) return "You don't have permission to do that on this company.";
  if (status === 404) return "That record wasn't found. It may have been removed.";
  if (status === 409) return "That changed a moment ago. Check it and try again.";
  if (status === 429) return "Too many requests just now. Wait a moment and try again.";
  if (axios.isAxiosError(error) && !error.response) return "ScanTrix didn't answer in time. Try again in a minute.";
  return "That didn't work just now. Try again in a minute, or contact support if it keeps happening.";
}

// Every branch is caught individually so one failed Savetrix call becomes a
// plain-language tool result the model can relay ("couldn't find that"),
// never a crash of the whole streaming response.
// Tools whose effects a user cannot undo from the chat panel. `confirm: true`
// alone does NOT authorize these — see the gate in callTool below.
// Every change asks first (17 Dec: vendors, GL accounts, invoices, bank lines,
// reimbursements, prepayments, the team), the same way in the chat and the MCP.
// Only the syncs don't: they refresh ScanTrix's own copy and change no books.
const NO_CONFIRM = new Set(["sync_accounts", "sync_tax_codes", "sync_bank_account"]);
export const DESTRUCTIVE_TOOLS: ReadonlySet<string> = new Set([...WRITE_TOOLS].filter((name) => !NO_CONFIRM.has(name)));

export interface CallToolOptions {
  /**
   * True only when the CLIENT reports that the human accepted the confirmation
   * dialog on this turn. Set from the request body, never from anything the
   * model produced.
   */
  userConfirmed?: boolean;
  /**
   * Id of the HTTP request being served. Consent tickets record the request
   * that minted them and are refused inside that same request, so the model
   * cannot mint one and spend it without the turn ending first.
   */
  requestId?: string;
  /** Request-scoped guard against the same write running twice in one turn. */
  consumed?: ConsumedOperations;
  /**
   * Consent ticket the CLIENT sent back with this request, having received it
   * out of band on the turn where confirmation was requested. Never sourced
   * from model output.
   */
  confirmedTicket?: string;
  /**
   * Tickets minted while serving this request, for the route to hand to the
   * client. Only the first is used — one pending confirmation at a time.
   */
  pendingTickets?: string[];
  /**
   * Records a successful write (src/lib/chatbot/audit.ts). The chat route
   * passes it with the signed-in person; absent = nothing recorded.
   */
  audit?: (tool: string, args: Record<string, unknown>) => Promise<void>;
  /**
   * Which Claude is asking: the dashboard chat (default) or the MCP connector.
   * Every audit event written while the tool runs reads "via Claude" (via.ts).
   */
  channel?: ClaudeChannel;
  /** Previews minted with the tickets, for the chat route to show in the Confirm dialog. */
  pendingPreviews?: string[];
  /** The exact calls the tickets were minted for, so the chat can repeat them after "Yes". */
  pendingCalls?: { name: string; args: Record<string, unknown> }[];
  /** The web app's own address, for links in answers (receipt uploads, emails). */
  appUrl?: string;
}

/** Ids that point at a bank line, checked before the Confirm step so nobody confirms a change to a line that isn't there. */
const LINE_TOOLS = new Set(["post_bank_line", "exclude_bank_line", "code_bank_line", "restore_bank_line", "match_bank_line_to_bill", "mark_bank_line_transfer", "not_a_transfer", "link_bank_line_to_ledger_entry"]);

function previewLookups(accessToken: string, qbConnectionId: string): PreviewLookups {
  return {
    invoice: async (id) => {
      const detail = await getInvoiceDetail(accessToken, qbConnectionId, { invoiceId: id });
      return "error" in detail ? null : { vendor: detail.vendor, invoiceNumber: detail.invoiceNumber, totalAmount: detail.totalAmount, currency: detail.currency, posted: detail.status === "auto" || detail.status === "manual" };
    },
    vendorName: async (id) => {
      const [active, inactive] = await Promise.all(["active", "inactive"].map((status) => savetrixGet<{ data?: { vendors?: Vendor[] } }>("/quickbooks/vendors", accessToken, qbConnectionId, status === "inactive" ? { status } : undefined).then((r) => r.data?.data?.vendors ?? []).catch(() => [] as Vendor[])));
      return [...active, ...inactive].find((v) => v._id === id)?.displayName ?? null;
    },
    taxName: async (id) => {
      const res = await savetrixGet<{ data?: unknown }>("/quickbooks/taxcodes", accessToken, qbConnectionId);
      const payload = res.data?.data as { items?: TaxCode[]; taxCodes?: TaxCode[] } | TaxCode[] | undefined;
      const items: TaxCode[] = Array.isArray(payload) ? payload : payload?.items || payload?.taxCodes || [];
      return items.map(toTaxCodeChatContext).find((t) => t.id === id)?.name ?? null;
    },
    glName: async (id) => (await listGLAccounts(accessToken, qbConnectionId)).accounts.find((a) => a.id === id)?.name ?? null,
  };
}

const CONFIRM_RULE =
  "Show the person exactly the preview below, word for word, and ask for a yes. Only after they say yes, call this tool again with exactly the same arguments";

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  accessToken: string,
  qbConnectionId: string,
  options: CallToolOptions = {},
): Promise<unknown> {
  try {
    // `requireConfirm` inside each destructive tool checks `args.confirm`,
    // which the MODEL writes — so on its own it authorizes nothing. Probing
    // this with the real prompt and schemas, the model set confirm:true and
    // executed a write on the very first turn (user said "I confirm, just do
    // it") with no dialog ever shown, and after a generic "Yes, proceed."
    // resolved an ambiguous vendor name to one of two near-identical records
    // on its own. So the human's actual click, reported by the client and
    // checked here, is the authorization; the model's flag is only a hint
    // about intent. Fails closed: no click, no write.
    // Refusals that need no click come before the Confirm button, never after it.
    const refused =
      name === "invite_team_member"
        ? await checkInvite(accessToken, qbConnectionId, args as unknown as InviteTeamMemberArgs)
        : name === "remove_team_member"
          ? await checkRemoveTeamMember(accessToken, qbConnectionId, args as { email: string })
          : name === "post_bank_line"
            ? await checkPostBankLine(accessToken, qbConnectionId, args as unknown as PostBankLineArgs)
            : name === "reject_reimbursement"
              ? checkRejectReimbursement(args as unknown as ReimbursementArgs)
              : name === "request_receipt"
                ? await checkRequestReceipt(accessToken, qbConnectionId, args as unknown as RequestReceiptArgs)
                : name === "import_bank_statement"
                  ? (() => {
                      const read = readStatementRows(args as unknown as ImportStatementArgs);
                      return "success" in read ? read : null;
                    })()
                  : LINE_TOOLS.has(name) && DESTRUCTIVE_TOOLS.has(name)
                    ? await checkLineExists(accessToken, qbConnectionId, args)
                    : null;
    if (refused) return refused;

    if (DESTRUCTIVE_TOOLS.has(name) && options.channel === "mcp") {
      // The MCP connector has no Confirm button of its own: ScanTrix writes
      // what will change, Claude shows it and waits for the person's yes
      // (Claude also asks before any tool marked as a change), and the
      // ticket ties that yes to these exact arguments.
      const requestId = options.requestId ?? "";
      const ticket = typeof args.confirmationToken === "string" ? args.confirmationToken : undefined;
      if (!ticket) {
        const preview = await describeChange(name, args, accessToken, qbConnectionId, previewLookups(accessToken, qbConnectionId));
        return {
          success: false,
          confirmationRequired: true,
          preview,
          confirmationToken: mintConsentTicket(name, args, accessToken, requestId || "mcp"),
          message: `${CONFIRM_RULE} plus this confirmationToken. If they say no, or change anything, don't call it.`,
        };
      }
      const verdict = verifyConsentTicket(ticket, name, args, accessToken, requestId || "mcp-run");
      if (!verdict.ok) {
        return {
          success: false,
          confirmationRequired: true,
          message:
            verdict.reason === "mismatch"
              ? "That yes was for different details. Call this tool again without confirmationToken to get a new preview, and ask again."
              : verdict.reason === "expired"
                ? "That yes has expired (10 minutes). Call this tool again without confirmationToken to get a new preview."
                : "This change still needs the person's yes. Call it without confirmationToken to get the preview.",
        };
      }
      if (options.consumed && !options.consumed.claim(name, args)) {
        return { success: false, message: "That action was already carried out — not repeating it." };
      }
    } else if (DESTRUCTIVE_TOOLS.has(name)) {
      const requestId = options.requestId ?? "";
      // Factor 1 — the human actually clicked. Not expressible by the model.
      if (options.userConfirmed !== true) {
        const ticket = requestId ? mintConsentTicket(name, args, accessToken, requestId) : undefined;
        const preview = await describeChange(name, args, accessToken, qbConnectionId, previewLookups(accessToken, qbConnectionId));
        if (ticket) {
          options.pendingTickets?.push(ticket);
          options.pendingPreviews?.push(preview);
          options.pendingCalls?.push({ name, args });
        }
        return {
          success: false,
          confirmationRequired: true,
          preview,
          message:
            `Action "${name}" needs the user to confirm it in the app before it can run. ` +
            "Show them the preview below, word for word, then ask them to confirm. " +
            "When they confirm, call this tool again with exactly the same arguments.",
        };
      }

      // Factor 2 — the arguments are the ones that were described to them.
      // Without this, a click meant for "deactivate Acme Corp" authorizes
      // whatever the model passes next.
      const verdict = verifyConsentTicket(
        options.confirmedTicket,
        name,
        args,
        accessToken,
        requestId,
      );
      if (!verdict.ok) {
        const ticket = requestId ? mintConsentTicket(name, args, accessToken, requestId) : undefined;
        if (ticket) {
          options.pendingTickets?.push(ticket);
          // Same index as its ticket: else the dialog shows the model's prose, or another call's preview, over this ticket (M-33).
          options.pendingPreviews?.push(await describeChange(name, args, accessToken, qbConnectionId, previewLookups(accessToken, qbConnectionId)));
          options.pendingCalls?.push({ name, args });
        }
        return {
          success: false,
          confirmationRequired: true,
          message:
            verdict.reason === "mismatch"
              ? "That confirmation was for a different record or different details than the ones you just sent. " +
                "Describe the exact change you want to make now and ask the user to confirm it again."
              : verdict.reason === "expired"
                ? "That confirmation has expired. Please ask the user to confirm again."
                : "This action still needs the user's confirmation for these exact details.",
        };
      }

      // Single-use within the turn: the model does sometimes repeat a call,
      // and a repeated post-to-QuickBooks is a duplicate bill.
      if (options.consumed && !options.consumed.claim(name, args)) {
        return {
          success: false,
          message: "That action was already carried out in this turn — not repeating it.",
        };
      }
    }

    const { confirmationToken: _ticket, ...rest } = args;
    void _ticket;
    // MCP: the checked confirmationToken is the person's yes, so the tools' own confirm flag is set here.
    const toolArgs = options.channel === "mcp" && DESTRUCTIVE_TOOLS.has(name) ? { ...rest, confirm: true } : rest;
    return await viaClaude(options.channel ?? "chat", async () => {
      const result = await runTool(name, toolArgs, accessToken, qbConnectionId, options.appUrl);
      if (WRITE_TOOLS.has(name) && options.audit && succeeded(result)) {
        // Never let the record fail the action the person asked for.
        await options.audit(name, toolArgs).catch((e) => console.error("[chat] audit:", (e as Error)?.message));
      }
      return result;
    });
  } catch (error) {
    // The raw error stays in the server log; the person reads a plain sentence.
    console.error(`[${options.channel ?? "chat"}] tool ${name} failed:`, axios.isAxiosError(error) ? `${error.response?.status ?? "no answer"} ${JSON.stringify(error.response?.data ?? error.message).slice(0, 300)}` : error instanceof Error ? error.message : error);
    return { success: false, message: friendlyError(error) };
  }
}

async function checkLineExists(accessToken: string, qbConnectionId: string, args: Record<string, unknown>): Promise<{ success: false; message: string } | null> {
  const ids = [args.transactionId, args.otherTransactionId].filter((x) => x !== undefined);
  if (!ids.every((id) => typeof id === "string" && LINE_ID.test(id))) return { success: false, message: "Unknown bank line. Call list_bank_lines first." };
  const lines = (await listBankLinesById(accessToken, qbConnectionId, ids as string[])) as { found?: number; success?: false; message?: string };
  if (lines.success === false) return { success: false, message: lines.message ?? "You can't do that on this company." };
  return lines.found === ids.length ? null : { success: false, message: "That bank line isn't on this company any more. Call list_bank_lines again." };
}

function succeeded(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const r = result as { success?: unknown; error?: unknown; confirmationRequired?: unknown };
  return r.success !== false && !r.error && !r.confirmationRequired;
}

async function runTool(name: string, args: Record<string, unknown>, accessToken: string, qbConnectionId: string, appUrl?: string): Promise<unknown> {
  const invoices = () => fetchAllInvoices(accessToken, qbConnectionId);
  switch (name as ToolName) {
    case "get_bank_line":
      return await getBankLine(accessToken, qbConnectionId, args as { transactionId: string }, invoices);
    case "list_bank_accounts":
      return await listBankAccounts(accessToken, qbConnectionId);
    case "code_bank_line":
      return await codeBankLine(accessToken, qbConnectionId, args as unknown as CodeBankLineArgs);
    case "restore_bank_line":
      return await restoreBankLine(accessToken, qbConnectionId, args as { transactionId: string });
    case "match_bank_line_to_bill":
      return await matchBankLineToBill(accessToken, qbConnectionId, args as { transactionId: string; billId: string }, invoices);
    case "mark_bank_line_transfer":
      return await markBankLineTransfer(accessToken, qbConnectionId, args as unknown as TransferArgs);
    case "not_a_transfer":
      return await notATransfer(accessToken, qbConnectionId, args as { transactionId: string; otherTransactionId: string });
    case "link_bank_line_to_ledger_entry":
      return await linkBankLineToLedgerEntry(accessToken, qbConnectionId, args as { transactionId: string; entryKey: string });
    case "request_receipt":
      return await requestReceipt(accessToken, qbConnectionId, args as unknown as RequestReceiptArgs, appUrl);
    case "attach_receipt":
      return await attachReceipt(accessToken, qbConnectionId, args as { transactionId: string }, appUrl);
    case "sync_bank_account":
      return await syncBankAccount(accessToken, qbConnectionId, args as { accountId?: string; accountName?: string });
    case "import_bank_statement":
      return await importBankStatement(accessToken, qbConnectionId, args as unknown as ImportStatementArgs);
    case "list_invoices":
      return await listInvoices(accessToken, qbConnectionId, args as ListInvoicesArgs);
    case "get_invoice_detail":
      return await getInvoiceDetail(accessToken, qbConnectionId, args as { invoiceId: string });
    case "summarize_spend":
      return await summarizeSpend(accessToken, qbConnectionId, args as unknown as SummarizeSpendArgs);
    case "list_vendors":
      return await listVendors(accessToken, qbConnectionId, args as { status?: "active" | "inactive" });
    case "list_gl_accounts":
      return await listGLAccounts(accessToken, qbConnectionId, args as { search?: string });
    case "list_tax_codes":
      return await listTaxCodes(accessToken, qbConnectionId);
    // ── write tools ────────────────────────────────────────────────────────
    case "update_invoice":
      return await updateInvoice(accessToken, qbConnectionId, args as unknown as UpdateInvoiceArgs);
    case "post_invoice_to_qb":
      return await postInvoiceToQuickBooks(accessToken, qbConnectionId, args as unknown as PostInvoiceToQbArgs);
    case "reject_invoice":
      return await rejectInvoice(accessToken, qbConnectionId, args as unknown as RejectInvoiceArgs);
    case "create_vendor":
      return await createVendor(accessToken, qbConnectionId, args as unknown as CreateVendorArgs);
    case "update_vendor":
      return await updateVendor(accessToken, qbConnectionId, args as unknown as UpdateVendorArgs);
    case "deactivate_vendor":
      return await deactivateVendor(accessToken, qbConnectionId, args as unknown as DeactivateVendorArgs);
    case "reactivate_vendor":
      return await reactivateVendor(accessToken, qbConnectionId, args as unknown as ReactivateVendorArgs);
    case "create_gl_account":
      return await createGLAccount(accessToken, qbConnectionId, args as unknown as CreateGLAccountArgs);
    case "sync_accounts":
      return await syncGLAccounts(accessToken, qbConnectionId);
    case "sync_tax_codes":
      return await syncTaxCodes(accessToken, qbConnectionId);
    case "invite_team_member":
      return await inviteTeamMember(accessToken, qbConnectionId, args as unknown as InviteTeamMemberArgs);
    case "get_pending_summary":
      return await getPendingSummary(accessToken, qbConnectionId);
    case "get_my_profile":
      return await getMyProfile(accessToken, qbConnectionId);
    case "list_team_members":
      return await listTeamMembers(accessToken, qbConnectionId);
    case "list_bank_lines":
      return await listBankLines(accessToken, qbConnectionId, args as { search?: string; tab?: string; account?: string });
    case "post_bank_line":
      return await postBankLine(accessToken, qbConnectionId, args as unknown as PostBankLineArgs);
    case "exclude_bank_line":
      return await excludeBankLine(accessToken, qbConnectionId, args as { transactionId: string });
    case "list_reimbursements_to_approve":
      return await listReimbursementsToApprove(accessToken, qbConnectionId);
    case "approve_reimbursement":
      return await approveReimbursement(accessToken, qbConnectionId, args as unknown as ReimbursementArgs);
    case "reject_reimbursement":
      return await rejectReimbursement(accessToken, qbConnectionId, args as unknown as ReimbursementArgs);
    case "list_prepayments":
      return await listPrepayments(accessToken, qbConnectionId, args as { status?: string });
    case "publish_prepayment":
      return await publishPrepayment(accessToken, qbConnectionId, args as { prepaymentId: string });
    case "remove_team_member":
      return await removeTeamMember(accessToken, qbConnectionId, args as { email: string });
    default:
      return { error: `Unknown tool: ${name}` };
  }
}
