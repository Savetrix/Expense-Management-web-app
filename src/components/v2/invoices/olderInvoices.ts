// Invoices list: which rows fold under "View older invoices" (Saurabh, 19 Dec).
// An invoice whose story is over (posted, auto or manual, failed, or
// rejected) and whose last change is more than 30 days ago is folded. Pending
// and processing invoices always show, however old: they still need someone.
// Pure, so it is tested without a screen (src/test/olderInvoices.test.ts).

export const OLDER_AFTER_DAYS = 30;
const DAY_MS = 86_400_000;

/** Settled: nothing left to do on it (rejected invoices are failed ones). */
const SETTLED = new Set(["auto", "manual", "failed"]);

/**
 * `at` is the time the list shows as "Received" (the last status change, else
 * the invoice date, else when it was uploaded); 0 when there is none, and an
 * invoice with no date is never folded.
 */
export function isOlderInvoice(invoice: { postedStatus?: string }, at: number, now: number): boolean {
  return SETTLED.has(invoice.postedStatus ?? "") && at > 0 && now - at > OLDER_AFTER_DAYS * DAY_MS;
}

/** Splits a list, keeping its order in both halves. */
export function splitOlder<T extends { postedStatus?: string }>(rows: readonly T[], at: (row: T) => number, now: number): { recent: T[]; older: T[] } {
  const recent: T[] = [];
  const older: T[] = [];
  for (const row of rows) (isOlderInvoice(row, at(row), now) ? older : recent).push(row);
  return { recent, older };
}
