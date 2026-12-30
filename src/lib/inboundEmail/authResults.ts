// SERVER-ONLY. Recovering SPF/DKIM/DMARC verdicts from fetched headers (§9).
//
// WHY THIS FILE EXISTS AT ALL. The original design assumed the provider would
// hand us authentication results on the webhook event. It does not: Resend's
// `email.received` payload carries `email_id`, `from`, `to`, `cc`, `bcc`,
// `received_for`, `message_id`, `subject` and `attachments` — no SPF/DKIM/DMARC,
// no spam score, no envelope sender (verified against their API reference).
// So the verdicts have to come from the `Authentication-Results` header on the
// message we fetch back with GET /emails/receiving/{id}.
//
// ── THE TRUST PROBLEM, STATED PLAINLY ────────────────────────────────────────
// `Authentication-Results` is only trustworthy when it was written by the MTA
// that actually performed the checks — here, the receiving provider. A forwarded
// invoice arrives carrying the ORIGINAL hop's headers too, and those are
// sender-controlled: anyone can type `Authentication-Results: x; dmarc=pass`
// into a message they send. Per RFC 7601 the receiving MTA prepends its own, so
// the topmost occurrence is the authentic one.
//
// Resend returns `headers` as a JSON OBJECT; a header that appears more than once
// arrives as one string holding a JSON list in header order, which
// resendClient.splitRepeatedHeader turns back into a list. Order alone is still
// not proof of who wrote a header, so the pin below is what we rely on.
//
// This is handled honestly rather than papered over:
//
//   1. Each header carries an `authserv-id` naming the server that authenticated
//      the message. INBOUND_EXPECTED_AUTHSERV_ID is REQUIRED (readInboundConfig
//      refuses to run without it) and only a header bearing that id is believed.
//   2. A header without the pinned id is `advisory`: surfaced in diagnostics,
//      never used to authenticate anyone.
//   3. This header IS part of the security gate: the alias allow-list can only
//      be satisfied by an address the pinned header authenticated (From via
//      DMARC or aligned DKIM, Return-Path via SPF — `authenticatedSenders` in
//      authorization.ts, checked in processInboundEvent).
import type { AuthVerdict, EmailAuthResults, InboundAuthResultsDiagnostics } from "./types";

/** Header values as the provider returns them: object, or array of pairs. */
export type FetchedHeaders = Readonly<Record<string, string | string[]>>;

/** Defined in types.ts so the store can persist it without importing this module. */
export type AuthResultsDiagnostics = InboundAuthResultsDiagnostics;

/** One passing method and the identity it vouched for (C-06). */
export interface AuthPass {
  method: "spf" | "dkim" | "dmarc";
  domain: string | null;
  /** spf only: the full MAIL FROM when it has a local part. */
  mailbox: string | null;
}

export interface DerivedAuthResults {
  results: EmailAuthResults;
  /** True when no verdict could be established — feeds `authResultsMissing`. */
  missing: boolean;
  diagnostics: AuthResultsDiagnostics;
  /** Passes stated by the chosen header. Not persisted. */
  passes: AuthPass[];
}

const MAX_DIAGNOSTIC_CHARS = 500;

function truncate(value: string | null): string | null {
  if (value === null) return null;
  return value.length > MAX_DIAGNOSTIC_CHARS ? `${value.slice(0, MAX_DIAGNOSTIC_CHARS)}…` : value;
}

/**
 * A header that occurred more than once can reach us as ONE string holding a
 * JSON list: `["amazonses.com; spf=pass ...","mx.microsoft.com 1; dkim=none ..."]`.
 * Seen 17 Nov 2026 on mail sent through Microsoft 365, which adds its own
 * Authentication-Results line: read as one header, the authserv-id came out as
 * `["",""]`, the pin matched nothing and a genuine email (spf, dkim and dmarc
 * all pass) was rejected. Such a string is split back into its headers.
 */
function splitListedValue(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [trimmed];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) && parsed.every((e) => typeof e === "string")) return parsed.map((e) => e.trim());
  } catch {
    // Not a JSON list after all: keep the value as it came.
  }
  return [trimmed];
}

/** Case-insensitive header read that tolerates every provider shape: a string, an array, or a string holding a JSON list. */
function readHeader(headers: FetchedHeaders, name: string): string[] {
  const wanted = name.toLowerCase();
  const out: string[] = [];
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== wanted) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const entry of values) {
      if (typeof entry !== "string" || !entry.trim()) continue;
      for (const one of splitListedValue(entry)) if (one) out.push(one);
    }
  }
  return out;
}

/**
 * Map one `method=result` verdict onto our closed union.
 *
 * RFC 7601 defines more results than we distinguish. `softfail` and `permerror`
 * collapse to "fail" only for SPF; a DKIM `temperror` is not a failure, it is an
 * absence, because treating a transient DNS problem as a forgery would reject
 * legitimate mail during someone else's outage.
 */
export function mapVerdict(raw: string | null | undefined): AuthVerdict {
  const value = raw?.trim().toLowerCase();
  if (!value) return "none";
  if (value === "pass") return "pass";
  if (value === "fail" || value === "softfail" || value === "permerror") return "fail";
  if (value === "none") return "none";
  // neutral, policy, temperror, unknown, and anything unrecognised.
  return "neutral";
}

interface ParsedHeader {
  authservId: string | null;
  results: EmailAuthResults;
  /** Did the header actually state any of the three methods? */
  stated: boolean;
  passes: AuthPass[];
}

const METHOD_SEGMENT = /^\s*(spf|dkim|dmarc|arc|iprev|auth|compauth|bimi)\s*=/i;

/** Value of `name=` in one `;`-segment, lowercased, quotes trimmed; "" → null. */
function propValue(segment: string, name: string): string | null {
  const escaped = name.replace(/\./g, "\\.");
  const match = segment.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(\\S*)`, "i"));
  const value = match?.[1].replace(/^"+|"+$/g, "").trim().toLowerCase();
  return value ? value : null;
}

/** spf identity: domain after the last '@' (or the whole value); mailbox only with a local part. */
function spfIdentity(value: string | null): { domain: string | null; mailbox: string | null } {
  if (!value) return { domain: null, mailbox: null };
  const at = value.lastIndexOf("@");
  const domain = (at >= 0 ? value.slice(at + 1) : value) || null;
  return { domain, mailbox: at > 0 && domain ? value : null };
}

function parsePasses(afterAuthservId: string): AuthPass[] {
  const passes: AuthPass[] = [];
  let pendingSpf: AuthPass | null = null;
  for (const segment of afterAuthservId.split(";")) {
    const envelopeFrom = /^\s*envelope-from\s*=/i.test(segment);
    if (envelopeFrom) {
      // SES/Resend: `spf=pass ... ; envelope-from=x@d.com; helo=h`.
      if (pendingSpf) Object.assign(pendingSpf, spfIdentity(propValue(segment, "envelope-from")));
      pendingSpf = null;
      continue;
    }
    if (METHOD_SEGMENT.test(segment)) pendingSpf = null;
    const match = segment.match(/^\s*(spf|dkim|dmarc)\s*=\s*pass\b/i);
    if (!match) continue;
    const method = match[1].toLowerCase() as AuthPass["method"];
    if (method === "dkim") {
      const d = propValue(segment, "header.d");
      const i = propValue(segment, "header.i");
      const fromI = i && i.includes("@") ? i.slice(i.lastIndexOf("@") + 1) || null : null;
      passes.push({ method, domain: d ?? fromI, mailbox: null });
    } else if (method === "dmarc") {
      passes.push({ method, domain: propValue(segment, "header.from"), mailbox: null });
    } else {
      const pass: AuthPass = { method, ...spfIdentity(propValue(segment, "smtp.mailfrom")) };
      passes.push(pass);
      if (pass.domain === null) pendingSpf = pass;
    }
  }
  return passes;
}

/**
 * Parse one `Authentication-Results` header.
 *
 * Shape (RFC 7601): `authserv-id; method=result reason=... (comment); method=result`
 * Real-world values are messy — comments in parentheses, quoted strings, extra
 * `header.d=` / `smtp.mailfrom=` properties, arbitrary whitespace and folding.
 * So rather than a strict grammar, comments and quoted strings are stripped and
 * then `method=result` pairs are matched, which is robust to the variation.
 */
export function parseAuthenticationResults(raw: string): ParsedHeader {
  // Unfold (a folded header arrives with embedded CRLF + leading whitespace).
  let value = raw.replace(/\r?\n[ \t]+/g, " ");
  // Drop comments, which may legally contain semicolons and '='.
  value = value.replace(/\((?:[^()\\]|\\.)*\)/g, " ");
  // Drop quoted strings for the same reason.
  value = value.replace(/"(?:[^"\\]|\\.)*"/g, '""');

  const firstSemi = value.indexOf(";");
  const head = (firstSemi >= 0 ? value.slice(0, firstSemi) : value).trim();
  // The authserv-id is the first token; a version number may follow it.
  const authservId = head.split(/\s+/)[0]?.trim().toLowerCase() || null;

  const results: EmailAuthResults = { spf: "none", dkim: "none", dmarc: "none" };
  let stated = false;

  // Match `method = result`, where method is one of the three we care about.
  // `[a-z0-9-]+` for the result covers pass/fail/softfail/temperror/permerror.
  const pairs = value.matchAll(/\b(spf|dkim|dmarc)\s*=\s*([a-z0-9-]+)/gi);
  for (const match of pairs) {
    const method = match[1].toLowerCase() as "spf" | "dkim" | "dmarc";
    const verdict = mapVerdict(match[2]);
    stated = true;
    // Multiple DKIM signatures are common (one per signing domain) and any pass
    // is a pass, so never let a later `dkim=fail` demote an earlier `dkim=pass`.
    if (results[method] === "pass") continue;
    results[method] = verdict;
  }

  const passes = parsePasses(firstSemi >= 0 ? value.slice(firstSemi + 1) : "");
  return { authservId: authservId === "" ? null : authservId, results, stated, passes };
}

/**
 * `Received-SPF: pass (domain of x designates ...)` — the older, SPF-only
 * header. Used only to fill an SPF verdict that `Authentication-Results` did not
 * state, never to overrule one.
 */
export function parseReceivedSpf(raw: string): AuthVerdict {
  const cleaned = raw.replace(/\((?:[^()\\]|\\.)*\)/g, " ").trim();
  return mapVerdict(cleaned.split(/[\s;]+/)[0]);
}

export interface DeriveOptions {
  /**
   * Provider's `authserv-id`. When set, ONLY a header bearing this id is
   * believed — which is what makes a forwarded message's inherited headers
   * unusable by an attacker.
   */
  expectedAuthservId?: string | null;
}

export function deriveAuthResults(
  headers: FetchedHeaders,
  options: DeriveOptions = {},
): DerivedAuthResults {
  const authHeaders = readHeader(headers, "authentication-results");
  const receivedSpfHeaders = readHeader(headers, "received-spf");
  const returnPath = readHeader(headers, "return-path")[0] ?? null;
  const expected = options.expectedAuthservId?.trim().toLowerCase() || null;

  const parsedAll = authHeaders.map((h) => ({ raw: h, parsed: parseAuthenticationResults(h) }));

  // With a pin configured, only a matching header counts. Without one, the
  // first header wins: RFC 7601 has the receiving MTA prepend its own, so the
  // topmost is the provider's whenever the provider preserved order.
  const matching = expected
    ? parsedAll.find((entry) => entry.parsed.authservId === expected)
    : parsedAll[0];

  const chosen = matching ?? null;
  let trust: AuthResultsDiagnostics["trust"];
  if (chosen && expected) trust = "verified";
  else if (chosen) trust = "advisory";
  else if (parsedAll.length > 0 && expected) trust = "rejected";
  else trust = "absent";

  const results: EmailAuthResults = chosen
    ? { ...chosen.parsed.results }
    : { spf: "none", dkim: "none", dmarc: "none" };

  // Fill an unstated SPF verdict from Received-SPF, but never overwrite one.
  if (results.spf === "none" && receivedSpfHeaders.length > 0) {
    results.spf = parseReceivedSpf(receivedSpfHeaders[0]);
  }

  const stated = Boolean(chosen?.parsed.stated) || results.spf !== "none";
  // A pin that matched nothing is treated as "no verdict", NOT as a pass: the
  // only header present is one we have decided not to believe.
  const missing = trust === "rejected" || !stated;

  return {
    results,
    missing,
    passes: chosen?.parsed.passes ?? [],
    diagnostics: {
      authenticationResults: truncate(chosen?.raw ?? parsedAll[0]?.raw ?? null),
      receivedSpf: truncate(receivedSpfHeaders[0] ?? null),
      returnPath: truncate(returnPath),
      authservId: chosen?.parsed.authservId ?? parsedAll[0]?.parsed.authservId ?? null,
      trust,
    },
  };
}
