// SERVER-ONLY. Turning validated bytes into an invoice.
//
// ── WHO CREATES THE INVOICE ──────────────────────────────────────────────────
// An inbound email has no browser session, so something has to hold authority to
// call the same `POST /invoices` the Upload button calls.
//
// The first implementation stored the accountant's own refresh token and acted
// as them. Measurement killed it: this backend permits exactly ONE live session
// per account, so that stored credential and the person's own browser fought
// over a single slot — signing in anywhere broke forwarding, and forwarding
// risked signing them out.
//
// It is now a dedicated service account (serviceAccount.ts), invited as a
// Contributor to each forwarding-enabled company. No user credential is stored
// anywhere.
//
// Either way this is NOT a second ingestion pipeline. It is the existing one,
// called from a webhook instead of from a click: same endpoint, same `X-QB-Id`,
// same OCR, extraction, vendor matching, duplicate detection, review and
// posting rules. The backend cannot tell the two channels apart, which is
// exactly the property §22 asks for.
//
// ── THE SEAM ─────────────────────────────────────────────────────────────────
// `IngestAuthority` exists so the credential story can change without touching
// the pipeline — and it has now earned that twice over. Swapping to a backend
// service credential later means writing one more implementation of these
// methods; pipeline.ts never learns of it.
import { SAVETRIX_API_BASE_URL } from "./config";
import { classifyHttpFailure } from "./idempotency";
import { getServiceAccessToken, readCreatorManages, type ServiceCredentials } from "./serviceAccount";

const UPLOAD_TIMEOUT_MS = 60_000;

export type AcquireOutcome =
  | { ok: true; accessToken: string }
  /**
   * Nobody can act for this company until a human fixes something — a wrong
   * service password, a disabled account, a lost membership. Permanent, so it
   * must not be retried for 32 hours.
   */
  | { ok: false; reason: "unauthorized"; detail: string }
  /** Upstream problem. Worth another delivery attempt. */
  | { ok: false; reason: "transient"; detail: string };

/**
 * Whether the alias's creator still runs the company (H-06). `unauthorized` is
 * the service account's own login being refused (reported as
 * `credential_expired`); `access_lost` is the company refusing the service
 * account (403/404, reported as `forwarding_access_lost`).
 */
export type CreatorCheck =
  | { ok: true; manages: boolean }
  | { ok: false; reason: "transient" | "unauthorized" | "access_lost"; detail: string };

export type UploadOutcome =
  | { ok: true; invoiceId: string | null }
  | {
      ok: false;
      transient: boolean;
      /** Structural, for logs and branching: "upload-403", "upload-500". */
      detail: string;
      /**
       * The backend's OWN words, when it gave any.
       *
       * Previously discarded, which is why a forwarded invoice that failed for a
       * perfectly explainable reason — "Duplicate invoice — '012345' already
       * exists" — was reported to the accountant as "The invoice couldn't be
       * processed." The dashboard showed the real reason and the forwarding
       * panel did not, for the same invoice.
       */
      message: string | null;
      /**
       * The request may have reached the backend and created the invoice (a
       * timeout, a dropped connection, a 504). Never retried: a redelivery
       * would post it a second time.
       */
      unknown?: boolean;
    };

/** Errors that mean the request never left this machine, so a retry can't duplicate. */
const NEVER_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

export function uploadNeverSent(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === "string" && NEVER_SENT_CODES.has(code);
}

const UNREACHABLE: UploadOutcome = { ok: false, transient: true, detail: "upload-unreachable", message: null };
const OUTCOME_UNKNOWN: UploadOutcome = {
  ok: false,
  transient: false,
  unknown: true,
  detail: "upload-outcome-unknown",
  message: null,
};

export interface IngestFile {
  bytes: Buffer;
  filename: string;
  mimeType: string;
}

/**
 * How the pipeline obtains authority to create an invoice in one company.
 *
 * Deliberately narrow, and deliberately says nothing about HOW the token is
 * obtained: any future mechanism (service credential, signed assertion, a
 * backend-internal call) satisfies the same three operations.
 */
export interface IngestAuthority {
  /** A token able to upload into this company. */
  acquire(qbConnectionId: string): Promise<AcquireOutcome>;
  /** Whether `userId` is still this company's owner or an accepted admin. */
  creatorManages(qbConnectionId: string, userId: string, accessToken: string): Promise<CreatorCheck>;
  uploadInvoice(
    file: IngestFile,
    accessToken: string,
    qbConnectionId: string,
  ): Promise<UploadOutcome>;
}

/** Probe the shapes the API is known to use, rather than assuming one. */
function pickString(payload: unknown, keys: readonly string[]): string | null {
  const record = payload as Record<string, unknown> | null;
  if (!record || typeof record !== "object") return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Dig an invoice id out of the upload response.
 *
 * The API wraps payloads as `{success, message, data}` and `data` may be the
 * invoice, `{invoice}`, or `{invoices: [...]}` — the same uncertainty
 * getInvoiceDetails already handles by probing. A null result is NOT a failure:
 * the upload succeeded, we simply could not name the invoice, and inventing an
 * id would be worse than recording none.
 */
export function extractInvoiceId(payload: unknown): string | null {
  const root = payload as Record<string, unknown> | null;
  if (!root || typeof root !== "object") return null;

  const data = root.data as Record<string, unknown> | undefined;
  const candidates: unknown[] = [
    data?.invoice,
    Array.isArray(data?.invoices) ? data?.invoices[0] : undefined,
    data,
    Array.isArray(root.invoices) ? root.invoices[0] : undefined,
    root.invoice,
    root,
  ];

  for (const candidate of candidates) {
    const id = pickString(candidate, ["_id", "id", "invoiceId"]);
    if (id) return id;
  }
  return null;
}

/**
 * A human-readable failure message from the invoice backend, if it gave one.
 *
 * The API wraps payloads as `{success, message, data}`, so `message` is the
 * field that carries text an accountant can act on. Anything that looks like a
 * machine token rather than a sentence is dropped — showing "ERR_QB_4021" to a
 * user is no better than showing nothing.
 */
export function readUpstreamMessage(payload: unknown): string | null {
  const record = payload as Record<string, unknown> | null;
  if (!record || typeof record !== "object") return null;
  const raw =
    pickString(record, ["message", "error"]) ??
    pickString(record.data as Record<string, unknown> | undefined, ["message", "error"]);
  if (!raw) return null;
  // Must read like a sentence: contains a space and some lower-case letters.
  if (!/\s/.test(raw) || !/[a-z]/.test(raw)) return null;
  return raw.length > 240 ? `${raw.slice(0, 240)}…` : raw;
}

export class ServiceAccountAuthority implements IngestAuthority {
  constructor(private readonly credentials: ServiceCredentials) {}

  /**
   * A service access token, cached for days at a time.
   *
   * Membership in the company is established when the user turns forwarding on
   * (serviceAccount.ensureServiceMembership), not here — inviting needs the
   * OWNER's token, and the owner is only present at that moment. If membership
   * were later removed, the upload below returns 403 and reports itself. A
   * roster read does now happen on every message, but in creatorManages, to
   * re-check the alias's creator (H-06), not here.
   */
  async acquire(_qbConnectionId: string): Promise<AcquireOutcome> {
    const outcome = await getServiceAccessToken(this.credentials);
    if (outcome.ok) return { ok: true, accessToken: outcome.accessToken };
    return outcome.reason === "unauthorized"
      ? { ok: false, reason: "unauthorized", detail: outcome.detail }
      : { ok: false, reason: "transient", detail: outcome.detail };
  }

  /**
   * Whether the alias's creator is still the owner or an accepted admin, read
   * from the company roster with the service account. A refused cached token
   * gets one fresh login, as in uploadInvoice.
   */
  async creatorManages(qbConnectionId: string, userId: string, accessToken: string): Promise<CreatorCheck> {
    let read = await readCreatorManages(accessToken, qbConnectionId, userId);
    if (read?.status === 401) {
      const refreshed = await getServiceAccessToken(this.credentials, { forceRefresh: true });
      if (!refreshed.ok) {
        return {
          ok: false,
          reason: refreshed.reason === "unauthorized" ? "unauthorized" : "transient",
          detail: `reauth-${refreshed.detail}`,
        };
      }
      read = await readCreatorManages(refreshed.accessToken, qbConnectionId, userId);
    }
    if (!read) return { ok: false, reason: "transient", detail: "members-unreachable" };
    if (read.status < 400) return { ok: true, manages: read.manages };
    if (read.status === 401) return { ok: false, reason: "unauthorized", detail: "members-401" };
    if (classifyHttpFailure(read.status) === "retryable") {
      return { ok: false, reason: "transient", detail: `members-${read.status}` };
    }
    return { ok: false, reason: "access_lost", detail: `members-${read.status}` };
  }

  /**
   * Post one file to `POST /invoices`, byte-for-byte the request the browser
   * makes.
   *
   * ONE file per request, even though multer accepts up to 10: attachments are
   * independent (§20), so a single unreadable file must not take the others down
   * with it, and per-attachment records need per-attachment outcomes.
   *
   * Content-Type is deliberately NOT set — `fetch` derives it from the FormData
   * along with the multipart boundary, and setting it by hand omits the boundary
   * and breaks server-side parsing. This is the same trap invoiceApi.ts's
   * scanInvoice documents.
   */
  async uploadInvoice(
    file: IngestFile,
    accessToken: string,
    qbConnectionId: string,
  ): Promise<UploadOutcome> {
    const send = async (token: string): Promise<{ response: Response } | { error: unknown }> => {
      const form = new FormData();
      // Field name "files" is what multer's upload.array("files", 10) collects.
      form.append(
        "files",
        new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }),
        file.filename,
      );
      try {
        const response = await fetch(`${SAVETRIX_API_BASE_URL}/invoices`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "X-QB-Id": qbConnectionId,
            Accept: "application/json",
          },
          body: form,
          signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
          cache: "no-store",
        });
        return { response };
      } catch (error) {
        return { error };
      }
    };
    // A request that may have landed (timeout, reset) is unknown, never retried.
    const failed = (error: unknown) => (uploadNeverSent(error) ? UNREACHABLE : OUTCOME_UNKNOWN);

    let sent = await send(accessToken);
    if ("error" in sent) return failed(sent.error);
    let response = sent.response;

    // A 401 means the cached token was refused. Sign in once more and retry —
    // this is the whole self-healing story, and it is safe because a refused
    // request never reached the invoice pipeline, so nothing can be duplicated.
    if (response.status === 401) {
      const refreshed = await getServiceAccessToken(this.credentials, { forceRefresh: true });
      if (!refreshed.ok) {
        return {
          ok: false,
          transient: refreshed.reason === "transient",
          detail: `reauth-${refreshed.detail}`,
          message: null,
        };
      }
      sent = await send(refreshed.accessToken);
      if ("error" in sent) return failed(sent.error);
      response = sent.response;
    }

    if (response.ok) {
      const payload = await response.json().catch(() => null);
      return { ok: true, invoiceId: extractInvoiceId(payload) };
    }

    // A gateway timeout: the backend may still have created the invoice.
    // 502 and 503 mean it never got the request, so they stay retryable.
    if (response.status === 504) return OUTCOME_UNKNOWN;

    // 403 here almost always means the service account is not a member of this
    // company — surfaced rather than retried, because no amount of waiting adds
    // a membership.
    const transient = classifyHttpFailure(response.status) === "retryable";
    const body = await response.json().catch(() => null);
    return {
      ok: false,
      transient,
      detail: `upload-${response.status}`,
      message: readUpstreamMessage(body),
    };
  }
}
