import { formatDetailAmount } from "@/lib/invoiceDetailTheme";
import { sameVendorName } from "@/lib/suggestions/invoicePicks";
import type { ExtractedData, InvoiceRecord } from "@/store/invoice/invoiceSlice";

const TOLERANCE = 0.02;
const near = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE;
const nonZero = (n: number) => Math.abs(n) > 0.01;

export interface TotalMismatchInput {
  /** scanned total − calculated total */
  gap: number;
  linesSum: number;
  computedTax: number;
  scannedTax: number;
  scannedSubtotal: number;
  chargesSum: number;
  scannedChargesSum: number;
  discountsSum: number;
  scannedDiscountsSum: number;
  /** On-screen discounts with no tax code (they don't reduce the tax). */
  uncodedDiscountsSum?: number;
  /** The invoice-level tax code's label, "" when none is set. */
  codeLabel: string;
  currency: string;
}

export interface TotalMismatchCause {
  cause: "tax" | "discountTax" | "lines" | "charges" | "discounts" | "other";
  /** Reads after "Likely cause: ". */
  text: string;
  /** The printed tax rate (%), for cause 'tax' when there's a base to divide by — on the subtotal less scanned discounts. */
  rate?: number;
  /** The same rate on the subtotal alone (a discount taken after tax, e.g. a credit). */
  altRate?: number;
}

// Rule-based, no AI call (user default for #24): the first cause whose own gap
// accounts for the whole difference wins.
export function explainTotalMismatch(input: TotalMismatchInput): TotalMismatchCause {
  const { gap, linesSum, computedTax, scannedTax, scannedSubtotal, codeLabel, currency } = input;
  const money = (n: number) => formatDetailAmount(n, currency);

  const taxGap = scannedTax - computedTax;
  // A missing line also misses its tax, at the rate the codes apply now.
  const effectiveRate = linesSum > 0 ? computedTax / linesSum : 0;
  // An uncoded discount doesn't lower the tax, so the codes give more than the
  // invoice: the fix is the discount's code, not the invoice's.
  const uncoded = input.uncodedDiscountsSum ?? 0;
  if (taxGap < -0.01 && near(taxGap, gap) && uncoded > 0.01 && near(-taxGap, uncoded * effectiveRate)) {
    return { cause: "discountTax", text: `the discount has no tax code, so it doesn't reduce the tax; give it the lines' tax code.` };
  }
  if (nonZero(taxGap) && near(taxGap, gap)) {
    const plain = scannedSubtotal || linesSum;
    // Tax is usually charged after a discount (13% of 180 − 20, not of 180).
    const base = plain - (input.scannedDiscountsSum > 0.01 ? input.scannedDiscountsSum : 0);
    const rate = base > 0 ? (scannedTax / base) * 100 : undefined;
    const altRate = plain > 0 && plain !== base ? (scannedTax / plain) * 100 : undefined;
    const ratePart = rate === undefined ? "" : ` (${Number(rate.toFixed(1))}%)`;
    const text =
      computedTax === 0 && scannedTax > 0
        ? `the invoice charges ${money(scannedTax)} tax${ratePart} but ${codeLabel ? `${codeLabel} adds none` : "no tax code is set"}.`
        : `${codeLabel || "the tax codes"} give${codeLabel ? "s" : ""} ${money(computedTax)}, the invoice shows ${money(scannedTax)}${ratePart}.`;
    return { cause: "tax", text, rate, altRate };
  }

  const lineGap = scannedSubtotal - linesSum;
  if (scannedSubtotal > 0 && nonZero(lineGap) && near(lineGap * (1 + effectiveRate), gap)) {
    return {
      cause: "lines",
      text: `line items add up to ${money(linesSum)}, but the invoice's subtotal is ${money(scannedSubtotal)}; a line may be missing or misread.`,
    };
  }

  const chargesGap = input.scannedChargesSum - input.chargesSum;
  if (chargesGap > 0.01 && near(chargesGap, gap)) {
    return { cause: "charges", text: `extra charges of ${money(chargesGap)} on the scan aren't included.` };
  }
  const discountGap = input.scannedDiscountsSum - input.discountsSum;
  // A removed discount also took its tax with it (20 off at 13% = 22.60).
  if (discountGap > 0.01 && (near(-discountGap, gap) || near(-discountGap * (1 + effectiveRate), gap))) {
    return { cause: "discounts", text: `a discount of ${money(discountGap)} on the scan isn't included.` };
  }

  return { cause: "other", text: `difference of ${money(Math.abs(gap))}; check line items, tax and charges.` };
}

// Must match the API's billTotalCheck reasons (pipeline.service.js), which all start "Tax doesn't match".
export const isTaxMismatchReason = (reason: string) => reason.includes("Tax doesn't match");

/** The code the bill posts with: every line's (own || invoice) code when they agree, else the invoice-level one (API planBillLines). */
export function effectiveTaxCode(data: Pick<ExtractedData, "taxCodeId" | "lineItems">): string | null {
  // Zero-amount lines are dropped from the bill, so they don't count.
  const codes = new Set(
    (data.lineItems ?? []).filter((l) => Number(l.amount ?? l.quantity * l.unitPrice) || 0).map((l) => l.taxCodeId || data.taxCodeId || null),
  );
  return codes.size === 1 ? [...codes][0] : (data.taxCodeId ?? null);
}

/** The effective tax code of this vendor's newest posted invoice (auto or manual), other than `excludeId`. */
// shortcut: reads GET /invoices, so a contributor sees only their own uploads and a posted claim receipt can count; add an API lookup if suggestions must be company-wide.
export function lastInvoiceTaxCode(
  invoices: InvoiceRecord[],
  { vendorId, vendorName, excludeId }: { vendorId: string; vendorName: string; excludeId: string },
): { taxCodeId: string; number: string; postedAt: string } | null {
  const last = invoices
    .filter((inv) => inv._id !== excludeId && (inv.postedStatus === "auto" || inv.postedStatus === "manual"))
    .filter((inv) =>
      vendorId && inv.vendor?.vendorDbId ? inv.vendor.vendorDbId === vendorId : sameVendorName(inv.extractedData?.vendorName ?? "", vendorName),
    )
    .sort((a, b) => (b.quickbooks?.postedAt ?? "").localeCompare(a.quickbooks?.postedAt ?? ""))[0];
  const taxCodeId = last?.extractedData && effectiveTaxCode(last.extractedData);
  return taxCodeId ? { taxCodeId, number: last.extractedData?.invoiceNumber ?? "", postedAt: last.quickbooks?.postedAt ?? "" } : null;
}

// Words most company names share — they say nothing about which company it is.
const GENERIC_WORDS = new Set([
  "inc", "ltd", "llc", "llp", "corp", "co", "pvt", "limited", "private", "company", "the", "and", "of",
  "technology", "technologies", "tech", "services", "service", "solutions", "systems", "group",
  "international", "global", "consulting", "software", "labs", "enterprises", "industries", "holdings",
]);

/** Ranks the API's similar vendors by the share of their name's distinctive words found in the scanned name; ties go to the shorter name. */
export function rankSuggestedVendors<V extends { displayName: string }>(scannedName: string, vendors: V[]): V[] {
  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !GENERIC_WORDS.has(w));
  const scanned = new Set(words(scannedName));
  const share = (v: V) => {
    const w = words(v.displayName);
    return w.length ? w.filter((x) => scanned.has(x)).length / w.length : 0;
  };
  return vendors
    .map((v) => ({ v, s: share(v) }))
    .sort((a, b) => b.s - a.s || a.v.displayName.length - b.v.displayName.length)
    .map((x) => x.v);
}

/** "6CKFOIBJ-0002" → "6CKFOIBJ-": upper-cased, trailing digits stripped. Only a prefix of 6+ alphanumerics with a letter and a digit counts (not "INV-"). */
export function numberPattern(n: string | null | undefined): string | null {
  const prefix = (n ?? "").trim().replace(/^#/, "").toUpperCase().replace(/\d+$/, "");
  const alnum = prefix.replace(/[^A-Z0-9]/g, "");
  return alnum.length >= 6 && /[A-Z]/.test(alnum) && /\d/.test(alnum) ? prefix : null;
}

export interface PatternVendor {
  vendorId?: string;
  vendorName: string;
  invoices: { id: string; number: string }[];
}
/** pattern → its vendors, from posted invoices only. */
export type PatternIndex = Map<string, PatternVendor[]>;

export function buildPatternIndex(invoices: InvoiceRecord[]): PatternIndex {
  const index: PatternIndex = new Map();
  for (const inv of invoices) {
    if (inv.postedStatus !== "auto" && inv.postedStatus !== "manual") continue;
    const number = inv.extractedData?.invoiceNumber ?? "";
    const pattern = numberPattern(number);
    const vendorId = inv.vendor?.vendorDbId || undefined;
    const vendorName = inv.extractedData?.vendorName ?? "";
    if (!pattern || (!vendorId && !vendorName.trim())) continue;
    const vendors = index.get(pattern) ?? [];
    index.set(pattern, vendors);
    let group = vendors.find((v) => (vendorId ? v.vendorId === vendorId : !v.vendorId && sameVendorName(v.vendorName, vendorName)));
    if (!group) vendors.push((group = { vendorId, vendorName, invoices: [] }));
    group.invoices.push({ id: inv._id, number });
  }
  // A prefix shared by many vendors is generic (e.g. "INV2024-"), not one vendor's numbering.
  for (const [pattern, vendors] of index) if (vendors.length > 3) index.delete(pattern);
  return index;
}

/** The vendor whose numbering `number` follows, when it has more posted invoices with that pattern than the current vendor. */
export function patternConflict(
  index: PatternIndex,
  { number, vendorId, vendorName, excludeId }: { number: string; vendorId?: string; vendorName: string; excludeId: string },
): { vendorId?: string; vendorName: string; numbers: string[] } | null {
  const pattern = numberPattern(number);
  const vendors = pattern ? index.get(pattern) : undefined;
  if (!vendors) return null;
  const numbersOf = (v: PatternVendor) => v.invoices.filter((i) => i.id !== excludeId).map((i) => i.number);
  // Same rule as lastInvoiceTaxCode: the id decides when both sides have one, else the name.
  const isOwn = (v: PatternVendor) => (vendorId && v.vendorId ? v.vendorId === vendorId : sameVendorName(v.vendorName, vendorName));
  let own = 0;
  let top: { v: PatternVendor; numbers: string[] } | null = null;
  for (const v of vendors) {
    const numbers = numbersOf(v);
    if (isOwn(v)) own += numbers.length;
    else if (!top || numbers.length > top.numbers.length) top = { v, numbers };
  }
  if (!top || top.numbers.length <= own) return null;
  return { vendorId: top.v.vendorId, vendorName: top.v.vendorName, numbers: top.numbers };
}

export const patternConflictText = (number: string, numbers: string[], vendorName: string) =>
  `#${number.replace(/^#/, "")} looks like ${vendorName}'s numbering (${numbers
    .slice(0, 2)
    .map((n) => `#${n}`)
    .join(", ")}${numbers.length > 2 ? ", …" : ""}). Check the vendor.`;

const LEGAL_WORDS = new Set(["inc", "ltd", "llc", "corp", "co", "pvt", "limited", "private", "company", "the", "and"]);
const companyWords = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !LEGAL_WORDS.has(w));

/** True when the printed bill-to names someone other than `company`: neither contains the other and they share no word longer than 2 characters. */
export function billToMismatch(billTo: string | null | undefined, company: string | null | undefined): boolean {
  const a = companyWords(billTo ?? "");
  const b = companyWords(company ?? "");
  if (!a.length || !b.length) return false;
  const as = ` ${a.join(" ")} `;
  const bs = ` ${b.join(" ")} `;
  if (as.includes(bs) || bs.includes(as)) return false;
  return !a.some((w) => w.length > 2 && b.includes(w));
}
