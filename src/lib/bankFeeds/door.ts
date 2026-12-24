// SERVER-ONLY. The one door every bank route goes through.
//
// The browser sends its own Savetrix access token (authFetch) and the company in
// `X-QB-Id`. This repo cannot verify the token's signature (no signing secret),
// so the backend vouches for it: one `GET /qb-connections` with the caller's
// token both proves the token is live and lists the companies the caller can
// act on, with their role in each. That one call replaces the two that email
// forwarding makes (identity, then ownership).
//
// The company id is never taken on trust: it must be in the caller's own list.
// Results are cached for 60 s per instance by sha256(token), except for connect
// and configure, which always ask; an "unavailable"
// answer is never cached, so a backend blip does not lock anyone out for a minute.
// Requests that arrive together share one backend call, and a busy or slow
// backend is asked once more: the backend limits each address to 20 calls per
// 5 s, and every call from this server comes from the same address.
import { createHash } from "node:crypto";

import { SAVETRIX_API_BASE_URL } from "./config";

export type BankRole = "owner" | "admin" | "accountant" | "contributor" | "unknown";

/** What each role may do, mirroring the backend's ROLE_PERMISSIONS (Scantrix_API src/constants/permissions.js). */
/** "paperwork": see the paperwork requests addressed to you and upload their receipts (every role, contributors included). */
/** "chat": use the in-app assistant (USE_CHAT: not contributors). */
export type BankAbility = "view" | "code" | "post" | "connect" | "configure" | "paperwork" | "chat";

const ABILITIES: Record<BankRole, BankAbility[]> = {
  // CONNECT_QBO, REVIEW_EDIT_GL, APPROVE_POST_QBO, VIEW_ALL_SCANS. "configure" =
  // company settings such as Smart Suggestions' Auto-classification (PRD: Owner or Admin).
  owner: ["view", "code", "post", "connect", "configure", "paperwork", "chat"],
  admin: ["view", "code", "post", "connect", "configure", "paperwork", "chat"],
  // REVIEW_EDIT_GL, APPROVE_POST_QBO, VIEW_ALL_SCANS — but not CONNECT_QBO
  accountant: ["view", "code", "post", "paperwork", "chat"],
  // Upload only: bank data is not theirs to see, except the lines someone
  // asked them for receipts for (paperwork.ts checks it's their request).
  contributor: ["paperwork"],
  unknown: [],
};

export function can(role: BankRole, ability: BankAbility): boolean {
  return ABILITIES[role].includes(ability);
}

export interface CallerConnection {
  id: string;
  name: string;
  status: string | null;
  role: BankRole;
  /** "quickbooks" | "xero"; absent on older backends = QuickBooks. */
  providerId: string;
  providerName: string;
  /** A contributor's pages (src/lib/pageAccess.ts); null = every page. */
  pageAccess: string[] | null;
}

/** While a company needs reconnecting, the chat reads ScanTrix's saved copies (live retest, 21 Dec). */
export const staleNote = (c: Pick<CallerConnection, "name" | "status" | "providerName">): string | undefined =>
  c.status === "reconnect_required"
    ? `${c.name} needs reconnecting to ${c.providerName}. Until it is reconnected in ScanTrix, this is ScanTrix's saved copy and may be out of date, and nothing can be posted to ${c.providerName}.`
    : undefined;

export interface Caller {
  userId: string;
  accessToken: string;
  connections: CallerConnection[];
}

export type DoorResult =
  | { ok: true; caller: Caller; connection: CallerConnection }
  | { ok: false; status: 401 | 403 | 409 | 503; error: string };

const TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 500;
const RETRY_PAUSE_MS = 1_000;
const MAX_RETRY_PAUSE_MS = 5_000;

interface CacheEntry {
  caller: Caller;
  expiresAt: number;
}
const g = globalThis as { __bankDoorCache?: Map<string, CacheEntry> };
const cache = (g.__bankDoorCache ??= new Map());
const inflight = new Map<string, Promise<VouchResult>>();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function toRole(value: unknown): BankRole {
  const role = typeof value === "string" ? value.toLowerCase() : "";
  return role === "owner" || role === "admin" || role === "accountant" || role === "contributor" ? role : "unknown";
}

/** `{ data: { connections: [...] } }`, the shape getMyQBConnections reads. */
export function readConnections(payload: unknown): CallerConnection[] {
  const root = asRecord(payload);
  const data = asRecord(root?.data);
  const list = [data?.connections, root?.connections, data, root].find((v) => Array.isArray(v));
  if (!Array.isArray(list)) return [];
  const out: CallerConnection[] = [];
  for (const entry of list) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = typeof item._id === "string" ? item._id : typeof item.id === "string" ? item.id : null;
    if (!id) continue;
    const provider = asRecord(item.provider);
    const providerId = typeof provider?.id === "string" ? provider.id : "quickbooks";
    out.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Company",
      status: typeof item.status === "string" ? item.status : null,
      role: toRole(item.role),
      providerId,
      providerName: typeof provider?.name === "string" ? provider.name : providerId === "xero" ? "Xero" : "QuickBooks",
      pageAccess: Array.isArray(item.pageAccess) ? item.pageAccess.filter((p): p is string => typeof p === "string") : null,
    });
  }
  return out;
}

/** JWT payload without signature verification — used only after the backend vouched for the token. */
function userIdFromToken(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    for (const key of ["id", "_id", "userId", "sub"]) {
      const v = payload?.[key];
      if (typeof v === "string" && v) return v;
    }
  } catch {
    // fall through
  }
  return null;
}

type VouchResult = { ok: true; caller: Caller } | { ok: false; reason: "unauthenticated" | "unavailable" };

type Attempt = { kind: "answer"; response: Response } | { kind: "retry"; detail: string; pauseMs: number };

/** How long the backend asks us to wait (Retry-After or RateLimit-Reset, in seconds), capped. */
function pauseFor(response: Response): number {
  const seconds = Number(response.headers.get("retry-after") ?? response.headers.get("ratelimit-reset"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_PAUSE_MS) : RETRY_PAUSE_MS;
}

async function askBackend(token: string): Promise<Attempt> {
  try {
    const response = await fetch(`${SAVETRIX_API_BASE_URL}/qb-connections`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (response.status === 429 || response.status >= 500) {
      return { kind: "retry", detail: `status ${response.status}`, pauseMs: pauseFor(response) };
    }
    return { kind: "answer", response };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return { kind: "retry", detail: name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000} s` : `network error (${name})`, pauseMs: RETRY_PAUSE_MS };
  }
}

async function vouchUncached(token: string, key: string): Promise<VouchResult> {
  let attempt = await askBackend(token);
  if (attempt.kind === "retry") {
    const first = attempt;
    await new Promise((resolve) => setTimeout(resolve, first.pauseMs));
    attempt = await askBackend(token);
    if (attempt.kind === "retry") {
      // Only the reason, never the token: the server log is where "ScanTrix could not confirm your account" gets explained.
      console.warn(`[bank door] ${SAVETRIX_API_BASE_URL}/qb-connections failed twice: ${first.detail}; then ${attempt.detail}`);
      return { ok: false, reason: "unavailable" };
    }
  }
  const response = attempt.response;
  if (response.status === 401 || response.status === 403) return { ok: false, reason: "unauthenticated" };
  if (!response.ok) {
    console.warn(`[bank door] ${SAVETRIX_API_BASE_URL}/qb-connections answered status ${response.status}`);
    return { ok: false, reason: "unavailable" };
  }

  const userId = userIdFromToken(token);
  if (!userId) return { ok: false, reason: "unauthenticated" };
  const caller: Caller = { userId, accessToken: token, connections: readConnections(await response.json().catch(() => null)) };

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { caller, expiresAt: Date.now() + CACHE_TTL_MS });
  return { ok: true, caller };
}

async function vouch(token: string, fresh = false): Promise<VouchResult> {
  const key = createHash("sha256").update(token).digest("hex");
  const hit = cache.get(key);
  if (!fresh && hit && hit.expiresAt > Date.now()) return { ok: true, caller: hit.caller };

  const pending = inflight.get(key);
  if (pending) return pending;
  const call = vouchUncached(token, key).finally(() => inflight.delete(key));
  inflight.set(key, call);
  return call;
}

/**
 * Checks the caller and their right to `ability` on the company in `X-QB-Id`.
 * `requireLiveConnection` refuses a company whose accounting link is broken
 * (posting needs it; reading a feed does not).
 */
export async function authorizeBank(
  request: Request,
  ability: BankAbility,
  options: { requireLiveConnection?: boolean } = {},
): Promise<DoorResult> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) return { ok: false, status: 401, error: "Sign in again to continue." };

  const qbConnectionId = request.headers.get("x-qb-id")?.trim();
  if (!qbConnectionId) return { ok: false, status: 403, error: "Pick a company first." };

  // L-33: rare, high-impact actions always ask the backend, so a just-removed or demoted member can't use a cached role.
  const vouched = await vouch(token, ability === "connect" || ability === "configure");
  if (!vouched.ok) {
    return vouched.reason === "unauthenticated"
      ? { ok: false, status: 401, error: "Your session has expired. Sign in again." }
      : { ok: false, status: 503, error: "ScanTrix could not confirm your account just now. Try again in a moment." };
  }

  const connection = vouched.caller.connections.find((c) => c.id === qbConnectionId);
  if (!connection || connection.status === "disconnected") {
    return { ok: false, status: 403, error: "You don't have access to this company." };
  }
  if (!can(connection.role, ability)) {
    const verb =
      ability === "connect"
        ? "connect or disconnect banks"
        : ability === "post"
          ? "post to the accounting software"
          : ability === "code"
            ? "code bank transactions"
            : ability === "configure"
              ? "change this company's settings"
              : ability === "chat"
                ? "use the assistant"
                : "see bank transactions";
    return { ok: false, status: 403, error: `Your role in ${connection.name} can't ${verb}.` };
  }
  if (options.requireLiveConnection && connection.status === "reconnect_required") {
    return { ok: false, status: 409, error: `Reconnect ${connection.providerName} for ${connection.name} first.` };
  }
  return { ok: true, caller: vouched.caller, connection };
}

/** Tests only. */
export function __resetBankDoorForTests(): void {
  cache.clear();
  inflight.clear();
}
