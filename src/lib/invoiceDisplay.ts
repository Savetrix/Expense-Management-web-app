// Shared invoice display helpers, consolidated from what Scantrix_v2 (mobile)
// reimplemented separately per screen (DashboardScreen's THEME_CONFIG/
// getInvoiceTitle/getInvoiceAmount, InvoiceListScreen + InvoiceDetailsScreen's
// own THEME_CONFIG copies, PendingInvoicesScreen's getPrimaryIssue). One
// source of truth here instead of repeating that per-screen drift.

export type InvoiceStatus = "auto" | "manual" | "pending" | "processing" | "failed";

export interface InvoiceStatusTheme {
  label: string;
  badgeClass: string;
  cardBgClass: string;
  /** Exact header/accent hex — kept alongside the Tailwind classes above
   * since headers use it as an inline background, not a text/bg utility. */
  accentHex: string;
  accentTextClass: string;
}

export const INVOICE_STATUS_THEME: Record<InvoiceStatus, InvoiceStatusTheme> = {
  auto: {
    label: "Auto Posted",
    badgeClass: "bg-primary-100 text-primary-700",
    // Theme's success tokens — StatRow (Dashboard's Auto-posted/Manually
    // Posted/Failed pills) reads cardBgClass/accentTextClass, which now
    // stay correctly paired in dark mode instead of a fixed light tint.
    cardBgClass: "bg-status-success-bg",
    accentHex: "#06332f",
    accentTextClass: "text-status-success-text",
  },
  manual: {
    label: "Manually Posted",
    badgeClass: "bg-warning/10 text-warning",
    cardBgClass: "bg-status-warning-bg",
    accentHex: "#EDA320",
    accentTextClass: "text-status-warning-text",
  },
  pending: {
    label: "Pending",
    badgeClass: "bg-trust-navy/10 text-trust-navy",
    cardBgClass: "bg-[#E8F1FD]",
    accentHex: "#1F3A5F",
    accentTextClass: "text-trust-navy",
  },
  processing: {
    label: "Processing",
    badgeClass: "bg-warning/10 text-warning",
    cardBgClass: "bg-[#FFF7E6]",
    accentHex: "#EDA320",
    accentTextClass: "text-[#EDA320]",
  },
  failed: {
    label: "Failed",
    badgeClass: "bg-error/10 text-error",
    cardBgClass: "bg-status-danger-bg",
    accentHex: "#E74949",
    accentTextClass: "text-status-danger-text",
  },
};

export interface InvoiceStatusPillStyle {
  label: string;
  /** Small status dot inside the pill. */
  dot: string;
  /** Colored text — unlike Badge's success/warning/error variants (dark
   * text on a tinted bg, chosen there for WCAG contrast), this pill's
   * design intentionally colors the text itself. */
  text: string;
  bg: string;
}

// Single source of truth for the colored status-dot pill (dot + colored
// text + tinted bg) used by every screen that lists invoices — dashboard's
// Recent list and the invoices list page must render this identically, so
// it lives here once instead of each screen keeping its own copy that can
// drift (which is exactly how they ended up showing different colors for
// the same postedStatus before).
export const INVOICE_STATUS_PILL_STYLE: Record<InvoiceStatus, InvoiceStatusPillStyle> = {
  auto: {
    label: "Auto Posted",
    dot: "bg-status-success-text",
    text: "text-status-success-text",
    bg: "bg-status-success-bg",
  },
  manual: {
    label: "Manually Posted",
    dot: "bg-status-info-text",
    text: "text-status-info-text",
    bg: "bg-status-info-bg",
  },
  pending: {
    label: "Pending",
    dot: "bg-status-warning-text",
    text: "text-status-warning-text",
    bg: "bg-status-warning-bg",
  },
  processing: {
    label: "Processing",
    // A dedicated status-neutral token trio (globals.css) — true grey, dark
    // mode aware, distinct from bg-border (which reads mint-tinted, not
    // grey) and bg-background-alt (too close to the row's own background
    // to read as a pill at all).
    dot: "bg-status-neutral-text",
    text: "text-status-neutral-text",
    bg: "bg-status-neutral-bg",
  },
  failed: {
    label: "Failed",
    dot: "bg-status-danger-text",
    text: "text-status-danger-text",
    bg: "bg-status-danger-bg",
  },
};

// Backend now populates changedBy/uploadedBy/postedBy as User refs
// (firstName/lastName/email); older cached data or a raw ObjectId string
// can still show up, so callers must tolerate both shapes.
export interface PopulatedUserRef {
  _id?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
}

export function getUserDisplayName(user?: string | PopulatedUserRef | null): string {
  if (!user || typeof user === "string") return "";
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || user.email || "";
}

export function getInvoiceStatus(status?: string): InvoiceStatus {
  if (status === "auto" || status === "manual" || status === "pending" || status === "processing" || status === "failed") {
    return status;
  }
  return "failed";
}

interface InvoiceLike {
  extractedData?: { vendorName?: string; invoiceNumber?: string; totalAmount?: number; currency?: string };
  file?: { originalName?: string };
  postedStatus?: string;
  statusHistory?: { reason?: string }[];
}

export function getInvoiceTitle(invoice: InvoiceLike): string {
  const vendor = invoice.extractedData?.vendorName;
  const invoiceNumber = invoice.extractedData?.invoiceNumber;
  if (vendor && invoiceNumber) return `${vendor} #${invoiceNumber}`;
  if (vendor) return vendor;
  const originalName = invoice.file?.originalName?.replace(/\.pdf$/i, "").replace(/%20/g, " ");
  return originalName || "Unknown Vendor";
}

export function getInvoiceAmount(invoice: InvoiceLike): string {
  const amount = invoice.extractedData?.totalAmount || 0;
  const currency = invoice.extractedData?.currency || "";
  return `${currency} ${amount}`.trim();
}

export function getInvoiceFailureReason(invoice: InvoiceLike): string {
  if (invoice.postedStatus !== "failed") return "";
  const latest = invoice.statusHistory?.[invoice.statusHistory.length - 1];
  return translateInvoiceReason(latest?.reason)?.message || "";
}

// Backend/QuickBooks failure reasons land in statusHistory[].reason verbatim
// (e.g. raw QBO fault text like "Business Validation Error: ... (code: 6000)",
// or "Pipeline failed: 401 Incorrect API key provided: sk-…" from the
// backend's invoice reader). Anything that *looks* raw is swapped for a short
// plain-language message. The raw text is never shown on screen — no
// "technical details" toggle — because it can hold part of a key (30 Nov,
// round 2). The details stay in the backend's own records and logs.
export interface TranslatedInvoiceReason {
  /** Plain-language text safe to show by default. */
  message: string;
  /** The untouched backend/QuickBooks text. Never render it: it can hold part of a key. */
  raw: string;
  /** False when `raw` already read as plain language and was passed through unchanged. */
  isTranslated: boolean;
}

const RAW_REASON_SIGNS: RegExp[] = [
  /\(code:\s*\d+\)/i,
  /business validation error/i,
  /\bfault\b/i,
  /\n\s*at\s+\S+/, // JS-style stack trace frame
  /^[a-z][\w.]*(?:error|exception):/i, // "TypeError: ...", "ValidationException: ..."
  /invalid_grant/i, // Intuit OAuth error code for a dead/revoked refresh token
  /invalid_token/i,
  /refresh token/i,
  // The backend's invoice reader and the AI/HTTP services behind it (30 Nov, round 2).
  /pipeline failed/i,
  /api[\s_-]?key/i,
  /\bsk-[\w*.…-]+/i,
  /\bbearer\s/i,
  /\b(?:openai|anthropic|gemini)\b/i,
  // An HTTP status only next to error words, so "Total 500.00 doesn't match" or "#401" stay readable.
  /(?:status(?: code)?|error|failed|http)\D{0,15}\b(?:401|403|429|500|502|503|504)\b/i,
  /\b(?:401|403|429|500|502|503|504)\s+(?:unauthori[sz]ed|forbidden|too many|internal|bad gateway|service unavailable|gateway time-?out|incorrect)/i,
  /\b(?:ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/,
  /unauthori[sz]ed|forbidden|socket hang up|status code/i,
];

const KNOWN_REASON_TRANSLATIONS: { test: RegExp; message: string }[] = [
  // 6000 is QuickBooks' catch-all "business validation" code — read the
  // detail before naming a cause.
  {
    test: /items need a tax rate/i,
    message: "A line on this invoice has no tax code. Set a tax code on every line (Exempt for untaxed charges) and post again.",
  },
  {
    test: /currency[\s\S]*\(code:\s*6000\)/i,
    message:
      "This invoice's currency doesn't match what your accounting software expects for this vendor. Update the currency or contact support.",
  },
  {
    test: /\(code:\s*6000\)/i,
    message: "Your accounting software refused this bill. Check the vendor, currency, GL accounts and tax codes, then post again.",
  },
  {
    test: /invalid_grant|invalid_token|refresh token/i,
    message: "The accounting software connection needs to be reconnected.",
  },
  {
    test: /pipeline failed|api[\s_-]?key|\bsk-|openai|anthropic|gemini/i,
    message: "Couldn't read this invoice. Try again, or contact support.",
  },
];

const GENERIC_REASON_FALLBACK = "This invoice needs attention before it can be posted.";

export function translateInvoiceReason(reason?: string | null): TranslatedInvoiceReason | null {
  const raw = (reason || "").trim();
  if (!raw) return null;

  const looksRaw = RAW_REASON_SIGNS.some((pattern) => pattern.test(raw));
  if (!looksRaw) {
    return { message: raw, raw, isTranslated: false };
  }

  const known = KNOWN_REASON_TRANSLATIONS.find(({ test }) => test.test(raw));
  return { message: known?.message || GENERIC_REASON_FALLBACK, raw, isTranslated: true };
}

export function formatInvoiceDate(dateStr?: string | null): string {
  if (!dateStr) return "—";
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

interface InvoiceWithDatesLike extends InvoiceLike {
  extractedData?: InvoiceLike["extractedData"] & { invoiceDate?: string | null };
  statusHistory?: { reason?: string; changedAt?: string }[];
}

export function getInvoicePostedDate(invoice: InvoiceWithDatesLike): string {
  const history = invoice.statusHistory;
  const latest = history && history.length > 0 ? history[history.length - 1] : undefined;
  return latest?.changedAt ? formatInvoiceDate(latest.changedAt) : formatInvoiceDate(invoice.extractedData?.invoiceDate);
}
