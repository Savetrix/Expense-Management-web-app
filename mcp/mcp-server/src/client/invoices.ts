import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import axios from "axios";
import FormData from "form-data";
import type { SavetrixClient } from "./savetrixClient.js";
import { unwrapList, unwrapOne, getPagination } from "./unwrap.js";
import type { ExtractedData } from "../types.js";

// Not derived from any documented Savetrix backend limit — the web app's own
// upload flow (src/store/invoice/invoiceApi.ts's scanInvoice) enforces no
// byte-size cap at all and just forwards whatever the browser picks. This is
// a safety ceiling against a runaway fileUrl download inside a serverless
// function, sized to comfortably cover real scanned invoices/photos (a
// multi-page scan or a phone photo can land in the 10-40 MB range). If the
// real backend has a lower limit, that surfaces as a real error from
// Savetrix itself rather than being pre-empted here.
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * The MCP client (Claude) rejects large string arguments before they ever
 * reach this server, so inline base64 only works for trivially small files.
 * Anything realistic must arrive via fileUrl or the browser upload page.
 */
export const MAX_INLINE_BASE64_BYTES = 8 * 1024;

/** What a caller may pass to savetrix_invoice_upload. All optional; exactly one source is required. */
export interface InvoiceUploadInput {
  fileUrl?: string;
  filePath?: string;
  fileBase64?: string;
  fileName?: string;
  mimeType?: string;
}

/** Caller-controlled (never model-controlled) constraints on where bytes may come from. */
export interface UploadSourceOptions {
  /**
   * Whether filePath may be read at all. False on the remote connector: the
   * only filesystem in reach there is the connector's OWN container, so a
   * path read is an arbitrary read of the deployment (e.g.
   * /proc/self/environ, which carries SAVETRIX_TOKEN_SECRET) rather than
   * anything belonging to the user. Local/stdio installs run on the user's
   * own machine and legitimately read local files, so this defaults to true.
   */
  allowFilePath?: boolean;
}

/** A resolved file, ready to be posted as multipart. */
export interface ResolvedUpload {
  bytes: Buffer;
  fileName: string;
  mimeType: string;
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  heic: "image/heic",
  tif: "image/tiff",
  tiff: "image/tiff",
};

const mimeFromName = (name: string): string => {
  const ext = basename(name).split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
};

/**
 * `::ffff:169.254.169.254` (and the hex form the WHATWG URL parser actually
 * normalizes it to, `::ffff:a9fe:a9fe`) is the SAME address as
 * 169.254.169.254 to the network stack, but matches none of the dotted-quad
 * patterns below. Fold any IPv4-mapped IPv6 address back to its IPv4 form so
 * one deny-list covers both spellings.
 */
const toIpv4IfMapped = (host: string): string => {
  const mapped = /^(?:0{1,4}:)*:{0,2}0{0,4}ffff:(.+)$/i.exec(host);
  if (!mapped) return host;
  const rest = mapped[1];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(rest)) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!hex) return host;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
};

/**
 * Reject URLs that point back at the deployment's own network. The server
 * fetches whatever URL it is handed, so without this a caller could use the
 * connector as a proxy to read cloud metadata endpoints or internal services.
 *
 * Residual limitation, accepted deliberately: this checks the LITERAL host
 * only. A public hostname whose DNS record resolves to an internal address
 * still passes. Closing that needs resolve-then-pin-the-socket (dns.lookup
 * plus a custom agent), which is a much larger change and brings its own
 * TOCTOU handling; the redirect refusal below removes the easy version of
 * this attack, which is what was actually exploitable.
 */
const assertFetchableUrl = (raw: string): URL => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`fileUrl is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("fileUrl must be an http(s) URL.");
  }
  const host = toIpv4IfMapped(url.hostname.toLowerCase().replace(/^\[|\]$/g, ""));
  const blocked =
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host);
  if (blocked) {
    throw new Error("fileUrl must point at a public host.");
  }
  return url;
};

const decodeBase64 = (raw: string): Buffer => {
  const encoded = raw.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error("fileBase64 is not valid base64 data.");
  }
  return Buffer.from(encoded, "base64");
};

const fileNameFromUrl = (url: URL): string => {
  const last = url.pathname.split("/").filter(Boolean).pop();
  return last && /\.[a-z0-9]{2,5}$/i.test(last) ? decodeURIComponent(last) : "invoice.pdf";
};

/** Turn any accepted input shape into bytes, enforcing "exactly one source". */
export const resolveUploadSource = async (
  input: InvoiceUploadInput,
  options: UploadSourceOptions = {},
): Promise<ResolvedUpload> => {
  const provided = (["fileUrl", "filePath", "fileBase64"] as const).filter(
    (k) => typeof input[k] === "string" && input[k]!.trim() !== "",
  );
  if (options.allowFilePath === false && provided.includes("filePath")) {
    throw new Error(
      "filePath is not accepted by this connector — it runs on a server and can only see its own filesystem, never yours. " +
        "Pass a public fileUrl, or call savetrix_invoice_upload_link for a browser upload link.",
    );
  }
  if (provided.length === 0) {
    throw new Error(
      "No file provided. Pass fileUrl (recommended for a remote connector), or call savetrix_invoice_upload_link to get a browser upload link.",
    );
  }
  if (provided.length > 1) {
    throw new Error(`Pass only one of fileUrl, filePath, or fileBase64 — got ${provided.join(", ")}.`);
  }

  if (input.fileUrl) {
    const url = assertFetchableUrl(input.fileUrl);
    let res;
    try {
      res = await axios.get<ArrayBuffer>(url.toString(), {
        responseType: "arraybuffer",
        // 30s was tight even before the limit was raised — a multi-MB file
        // over a slow origin can take longer than that to download.
        timeout: 60000,
        maxContentLength: MAX_UPLOAD_BYTES,
        maxBodyLength: MAX_UPLOAD_BYTES,
        // Refuse redirects outright rather than following them. Only the
        // FIRST url ever reaches assertFetchableUrl, so a perfectly public
        // host answering 302 -> http://169.254.169.254/ walked straight past
        // the whole deny-list above. Re-validating each hop in axios's
        // beforeRedirect hook would also work, but that hook belongs to the
        // follow-redirects layer and is silently skipped for a non-Node
        // adapter — a check that can vanish is worse than no redirect at all,
        // and a share link that 302s can just be resolved by the caller.
        maxRedirects: 0,
      });
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status !== undefined && status >= 300 && status < 400) {
        throw new Error(
          `fileUrl redirected (HTTP ${status}) and redirects are not followed, because the destination is never re-checked against the internal-host rules. Pass the final direct download link instead.`,
        );
      }
      throw error;
    }
    const bytes = Buffer.from(res.data);
    if (bytes.length === 0) throw new Error(`fileUrl returned an empty file: ${input.fileUrl}`);
    const fileName = input.fileName ?? fileNameFromUrl(url);
    const headerType = String(res.headers?.["content-type"] ?? "").split(";")[0].trim();
    return {
      bytes,
      fileName,
      mimeType: input.mimeType ?? (headerType || mimeFromName(fileName)),
    };
  }

  if (input.filePath) {
    const stat = statSync(input.filePath);
    if (!stat.isFile()) throw new Error(`Not a file: ${input.filePath}`);
    if (stat.size > MAX_UPLOAD_BYTES) throw new Error(`Invoice files must be ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB or smaller.`);
    const fileName = input.fileName ?? basename(input.filePath);
    return {
      bytes: readFileSync(input.filePath),
      fileName,
      mimeType: input.mimeType ?? mimeFromName(input.filePath),
    };
  }

  const bytes = decodeBase64(input.fileBase64!);
  if (!input.fileName) throw new Error("fileName is required when passing fileBase64.");
  if (bytes.length > MAX_INLINE_BASE64_BYTES) {
    throw new Error(
      `Inline fileBase64 is limited to ${MAX_INLINE_BASE64_BYTES / 1024} KB because the MCP client truncates large tool arguments. ` +
        "Use fileUrl, or call savetrix_invoice_upload_link for a browser upload link.",
    );
  }
  return {
    bytes,
    fileName: basename(input.fileName),
    mimeType: input.mimeType ?? mimeFromName(input.fileName),
  };
};

/** Post already-resolved bytes to the Savetrix API. Used by the upload page too. */
export const uploadInvoiceBytes = async (
  client: SavetrixClient,
  file: ResolvedUpload,
): Promise<unknown> => {
  if (file.bytes.length > MAX_UPLOAD_BYTES) {
    throw new Error(`Invoice files must be ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB or smaller.`);
  }
  const form = new FormData();
  form.append("files", file.bytes, {
    filename: file.fileName,
    contentType: file.mimeType,
  });
  const res = await client.api.post("/invoices", form, {
    headers: { ...form.getHeaders() },
    // Override the shared client's 30s default — a large multipart body over
    // a slow connection can legitimately take longer than that.
    timeout: 120000,
  });
  return res.data;
};

export const uploadInvoice = async (
  client: SavetrixClient,
  input: InvoiceUploadInput,
  options: UploadSourceOptions = {},
): Promise<unknown> =>
  uploadInvoiceBytes(client, await resolveUploadSource(input, options));

// The backend keeps a failed scan's raw error on the invoice (e.g. "Pipeline
// failed: 401 Incorrect API key provided: sk-…"). An AI app would repeat it to
// the person, key fragment included, so any such text is replaced with a
// plain message before it leaves this server (30 Nov, round 2).
const RAW_ERROR = /pipeline failed|api[\s_-]?key|\bsk-[\w*.…-]{2,}|\bbearer\s/i;
export const PLAIN_READ_ERROR = "Couldn't read this invoice. Try again, or contact support.";

export function scrubRawErrors<T>(value: T): T {
  if (typeof value === "string") return (RAW_ERROR.test(value) ? PLAIN_READ_ERROR : value) as T;
  if (Array.isArray(value)) return value.map(scrubRawErrors) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubRawErrors(v)])) as T;
  }
  return value;
}

export const listInvoices = async (
  client: SavetrixClient,
  args: { page?: number; limit?: number; status?: string },
): Promise<unknown> => {
  const res = await client.api.get("/invoices", {
    params: { page: args.page ?? 1, limit: args.limit ?? 100, ...(args.status ? { postedStatus: args.status } : {}) },
  });
  return { invoices: scrubRawErrors(unwrapList(res, ["invoices"])), pagination: getPagination(res) };
};

export const getInvoice = async (
  client: SavetrixClient,
  invoiceId: string,
): Promise<unknown> => {
  const res = await client.api.get(`/invoices/${encodeURIComponent(invoiceId)}`);
  return scrubRawErrors(unwrapOne(res, ["invoice"]));
};

export const updateInvoiceExtractedData = async (
  client: SavetrixClient,
  args: { invoiceId: string; extractedData: Partial<ExtractedData> },
): Promise<unknown> => {
  const res = await client.api.patch(`/invoices/${encodeURIComponent(args.invoiceId)}`, {
    extractedData: args.extractedData,
  });
  return res.data;
};

export const postInvoiceToQuickBooks = async (
  client: SavetrixClient,
  args: { invoiceId: string; vendorId: string; extractedData: Partial<ExtractedData> },
): Promise<unknown> => {
  const res = await client.api.patch(`/invoices/${encodeURIComponent(args.invoiceId)}`, {
    vendorId: args.vendorId,
    postedStatus: "manual",
    extractedData: args.extractedData,
  });
  return res.data;
};

export const rejectInvoice = async (
  client: SavetrixClient,
  args: { invoiceId: string; reason?: string },
): Promise<unknown> => {
  const res = await client.api.patch(`/invoices/${encodeURIComponent(args.invoiceId)}`, {
    postedStatus: "failed",
    ...(args.reason ? { reason: args.reason } : {}),
  });
  return res.data;
};
