import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";

export const WEEKLY_SCAN_WEEKS = 5;
const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

/** Invoices scanned in each of the last `weeks` rolling 7-day periods, oldest first (moved from the Dashboard, 30 Nov). */
export function computeWeeklyScans(invoices: Pick<InvoiceRecord, "createdAt">[], now = Date.now(), weeks = WEEKLY_SCAN_WEEKS) {
  const buckets = Array.from({ length: weeks }, (_, i) => ({ count: 0, weekStart: new Date(now - (weeks - i) * MS_PER_WEEK) }));
  for (const invoice of invoices) {
    if (!invoice.createdAt) continue;
    const scannedAt = new Date(invoice.createdAt).getTime();
    if (Number.isNaN(scannedAt)) continue;
    const age = now - scannedAt;
    if (age < 0 || age >= weeks * MS_PER_WEEK) continue;
    buckets[weeks - 1 - Math.floor(age / MS_PER_WEEK)].count += 1;
  }
  return {
    buckets,
    total: buckets.reduce((sum, bucket) => sum + bucket.count, 0),
    max: Math.max(...buckets.map((bucket) => bucket.count), 1),
  };
}
