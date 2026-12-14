// The "Needs your attention" rows and the Dashboard charts, shared by the
// server (pending.ts, charts.ts) and the Dashboard. No server imports here.
export type PendingKey = "invoices" | "bank" | "reimbursements" | "monthEnd";

/** One waiting item, shown when its row is opened. */
export interface PendingItem {
  id: string;
  /** The vendor, payee or person. */
  title: string;
  /** A short reference: the invoice number, "3 receipts", "12 months". */
  ref: string | null;
  /** YYYY-MM-DD (or an ISO time) — when it happened or was sent. */
  date: string | null;
  /** As the feature shows it: a bank line keeps its sign (negative = money out). null = no amount. */
  amount: number | null;
  currency: string | null;
  href: string;
}

export interface PendingCard {
  key: PendingKey;
  /** null when the count couldn't be read (see error). */
  count: number | null;
  error: string | null;
  /** Opens the feature already showing the pending items. */
  href: string;
  /** Up to PENDING_ITEMS of the waiting items, newest first. */
  items: PendingItem[];
}

export const PENDING_ITEMS = 5;

/** Waiting work first (in feature order), then rows that couldn't load. Rows with nothing waiting are left out. */
export function orderCards(cards: PendingCard[]): PendingCard[] {
  const rank = (c: PendingCard) => (c.count === null ? 1 : 0);
  return cards.filter((c) => c.count === null || c.count > 0).sort((a, b) => rank(a) - rank(b));
}

// ------------------------------------------------------------------ charts

/** One week of bank lines, by the line's bank date. */
export interface BankWeek {
  /** Monday, YYYY-MM-DD. */
  weekStart: string;
  /** Posted, matched to a bill, a transfer, or excluded. */
  done: number;
  /** The bank screen's "To review" tab. */
  toReview: number;
}

export interface SpendAccount {
  id: string;
  name: string;
  amount: number;
}

export interface DashboardCharts {
  /** Last 8 weeks; null = this person can't see bank lines, or bank feeds are off. */
  bankWeeks: BankWeek[] | null;
  /** Spend by GL account for the latest month that has any; null = not shown to this role. */
  spend: {
    /** YYYY-MM, or null when nothing was posted yet. */
    month: string | null;
    currency: string | null;
    /** Biggest first; the rest summed into one "Other accounts" entry. */
    accounts: SpendAccount[];
    total: number;
    /** Lines in other currencies, left out of the total. */
    otherCurrencyLines: number;
  } | null;
  /** Bank lines ScanTrix filled in by itself that a person then posted. null = not shown. */
  filledIn: { posted: number; unchanged: number } | null;
}
