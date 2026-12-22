import type { Discount, LineItem } from "@/store/invoice/invoiceSlice";
import type { TaxCode } from "@/store/quickBooks/quickBooksSlice";

// TaxCode's shape varies by environment (see quickBooksSlice.ts) — fall back
// across every field name the live API and older shapes have used.
export const taxCodeId = (taxCode: TaxCode) =>
  taxCode.id || taxCode.qbTaxCodeId || taxCode.Id || taxCode._id || "";

export const taxCodeName = (taxCode: TaxCode) =>
  taxCode.name || taxCode.Name || taxCodeId(taxCode);

// 12 → "12%", 9.975 → "9.975%". null/undefined → "" (rate unknown — show nothing rather than a misleading 0%).
export const formatTaxRate = (rate?: number | null) =>
  rate == null || !Number.isFinite(rate) ? "" : `${Number(rate.toFixed(3))}%`;

// Display-only label, e.g. "HST BC (12%)". Deliberately separate from
// taxCodeName(), which search/filter/chatbot code matches against by name.
export const taxCodeLabel = (taxCode: TaxCode) => {
  const rate = formatTaxRate(taxCode.totalRate);
  return rate ? `${taxCodeName(taxCode)} (${rate})` : taxCodeName(taxCode);
};

export const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

// Tax is computed from line items, less any discount that carries a tax code
// (that discount's amount comes off the taxable base of its code's rates).
// Extra charges are never taxed. Each line uses its own taxCodeId,
// else the invoice-level (vendor) one, else 0%. Mirrors how QuickBooks itself
// computes a Bill's tax: taxable amounts are pooled per tax RATE (so GST on
// a "GST" line and a "GST/PST BC" line is one pool) and each pool is rounded
// once — rounding per line instead would drift from QB by a cent here and
// there. hasUnknownRate = some line's code has no synced rate (or isn't in
// the list at all); that line contributes 0 and the UI flags it.
export function computeLineItemsTax(
  items: LineItem[],
  fallbackTaxCodeId: string,
  taxCodeById: Map<string, TaxCode>,
  discounts: Discount[] = [],
): {
  tax: number;
  hasUnknownRate: boolean;
  usedCodeIds: string[];
  /** One entry per QuickBooks tax rate actually charged (0% rates omitted). */
  breakdown: { rateId: string; name: string; rate: number; amount: number }[];
} {
  const pools = new Map<string, { name: string; rate: number; base: number }>();
  const usedCodeIds = new Set<string>();
  let hasUnknownRate = false;

  // Line items add to their code's taxable base; discounts with an explicit
  // tax code subtract from it (a discount with none leaves tax untouched).
  const taxedRows = [
    ...items.map((item) => ({ codeId: item.taxCodeId || fallbackTaxCodeId, amount: Number(item.amount) || 0 })),
    ...discounts
      .filter((d) => d.taxCodeId)
      .map((d) => ({ codeId: d.taxCodeId as string, amount: -(Number(d.amount) || 0) })),
  ];

  for (const { codeId, amount } of taxedRows) {
    if (!codeId) continue;
    usedCodeIds.add(codeId);
    const code = taxCodeById.get(codeId);
    if (!code || code.totalRate == null) {
      hasUnknownRate = true;
      continue;
    }
    for (const component of code.taxRateIds ?? []) {
      if (component.rate == null) continue;
      const pool = pools.get(component.value) ?? { name: component.name, rate: component.rate, base: 0 };
      pool.base += amount;
      pools.set(component.value, pool);
    }
  }

  const breakdown = [...pools.entries()]
    // base floored at 0 — a discount can never produce negative tax.
    .map(([rateId, { name, rate, base }]) => ({ rateId, name, rate, amount: roundMoney((Math.max(0, base) * rate) / 100) }))
    .filter((entry) => entry.rate > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  const tax = breakdown.reduce((sum, entry) => sum + entry.amount, 0);
  return { tax: roundMoney(tax), hasUnknownRate, usedCodeIds: [...usedCodeIds], breakdown };
}

// The synced code whose total rate matches a printed rate (within ±0.2, since
// the rate is worked back from rounded money). Several matches are narrowed by
// a word shared with the scanned tax lines ("HST" → "HST ON"); still ambiguous
// → null, so ScanTrix never guesses between two codes (24 Nov rule).
export function taxCodeForRate(codes: TaxCode[], rate: number, hints: string[]): TaxCode | null {
  const candidates = codes.filter(
    (code) => !code.isDeleted && code.totalRate != null && Math.abs(code.totalRate - rate) <= 0.2,
  );
  if (candidates.length <= 1) return candidates[0] ?? null;
  // Generic words and numbers don't tell codes apart, so they never decide the pick.
  const generic = new Set(["tax", "taxes", "on", "sales", "rate", "of", "the"]);
  const words = (text: string) => (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !generic.has(w));
  const hintWords = new Set(hints.flatMap(words));
  const hinted = candidates.filter((code) => words(taxCodeName(code)).some((w) => hintWords.has(w)));
  return hinted.length === 1 ? hinted[0] : null;
}
