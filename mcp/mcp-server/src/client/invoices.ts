import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import axios, { type LookupAddressEntry } from "axios";
import FormData from "form-data";
import type { SavetrixClient } from "./savetrixClient.js";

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

// Everything that isn't the public internet, both families. BlockList also
// matches IPv4-mapped IPv6 (::ffff:a.b.c.d) against the IPv4 rules (L-36).
const PRIVATE_RANGES = new BlockList();
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) {
  PRIVATE_RANGES.addSubnet(net, prefix, "ipv4");
}
// ::/96 = unspecified, loopback and IPv4-compatible (::a.b.c.d).
for (const [net, prefix] of [["::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
  PRIVATE_RANGES.addSubnet(net, prefix, "ipv6");
}
const isPrivateIp = (ip: string): boolean => {
  const family = isIP(ip);
  return family !== 0 && PRIVATE_RANGES.check(ip, family === 6 ? "ipv6" : "ipv4");
};

/** DNS for fileUrl downloads: refuses a host if ANY address is private, and the socket connects only to these addresses. */
export const publicLookup = async (hostname: string): Promise<[LookupAddressEntry[]]> => {
  const addresses = await dnsLookup(hostname, { all: true });
  if (addresses.length === 0 || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error("fileUrl must point at a public host.");
  }
  return [addresses.map((a) => ({ address: a.address, family: a.family as 4 | 6 }))];
};

/**
 * Reject URLs that point back at the deployment's own network. The server
 * fetches whatever URL it is handed, so without this a caller could use the
 * connector as a proxy to read cloud metadata endpoints or internal services.
 *
 * Hostnames are checked again at connect time by publicLookup, which pins the socket to the addresses it checked.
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
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const blocked = host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || isPrivateIp(host);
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
        // Resolve, refuse private addresses, and connect only to the checked ones (no rebinding).
        lookup: publicLookup,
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
