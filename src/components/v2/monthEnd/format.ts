import { formatDetailAmount } from "@/lib/invoiceDetailTheme";

import type { AccountUse, AccrualStatus, MonthEndAccountDto, PrepaymentDisplayStatus, PrepaymentDto } from "@/store/monthEnd/monthEndApi";

// Display helpers for the month-end trackers. The schedule maths itself is
// the backend's (Scantrix_API utils/prepayment_schedule.js) — the page only
// shows what it returns.

/** Parses YYYY-MM-DD as a UTC date so local time zones never shift the day. */
function parseIso(iso: string | null | undefined): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function dateLabel(iso: string | null | undefined): string {
  const d = parseIso(iso);
  return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—";
}

export function rangeLabel(startIso: string, endIso: string | null): string {
  return `${dateLabel(startIso)} – ${dateLabel(endIso)}`;
}

/** An asset's depreciation period; its end follows from the useful life, so there's none before that's set. */
export function assetPeriodLabel(inServiceIso: string, endIso: string | null): string {
  return endIso ? rangeLabel(inServiceIso, endIso) : `${dateLabel(inServiceIso)} – useful life not set`;
}

/**
 * Why an asset's useful life / salvage value can't be saved, or "". Same
 * rules as the API (INVALID_USEFUL_LIFE, INVALID_SALVAGE): a whole number of
 * months 1–120 (blank = not set yet), salvage 0 or more with up to 2 decimals
 * and below the cost.
 */
export function assetFieldsError(life: string, salvage: string, cost: number): string {
  const l = life.trim();
  if (l && !(/^\d+$/.test(l) && Number(l) >= 1 && Number(l) <= 120)) return "The useful life must be a whole number of months from 1 to 120.";
  const v = salvage.trim() || "0";
  if (!/^\d+(\.\d{0,2})?$/.test(v)) return "The salvage value must be a number of 0 or more, with up to 2 decimals.";
  if (Math.round(Number(v) * 100) >= Math.round(cost * 100)) return "The salvage value must be less than the cost.";
  return "";
}

/**
 * Picker options: the accounts usable as `use`. `keep` ids stay selectable
 * even if their tags say otherwise, so a saved choice never silently
 * disappears from its dropdown.
 */
export function accountOptionsFor(accounts: MonthEndAccountDto[], use: AccountUse, keep: (string | null | undefined)[] = []): { value: string; label: string }[] {
  return accounts.filter((a) => a.uses.includes(use) || keep.includes(a.qbAccountId)).map((a) => ({ value: a.qbAccountId, label: a.name }));
}

/** "13–30 Nov 2026", or "Dec 2026" for a whole month. */
export function periodCoveredLabel(start: string, end: string, days: number): string {
  const s = parseIso(start);
  const e = parseIso(end);
  if (!s || !e) return "—";
  const month = s.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const lastDay = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0)).getUTCDate();
  if (s.getUTCDate() === 1 && e.getUTCDate() === lastDay) return month;
  return `${s.getUTCDate()}–${e.getUTCDate()} ${month} (${days} day${days === 1 ? "" : "s"})`;
}

export function formatMoney(amount: number, currency?: string | null): string {
  return formatDetailAmount(amount, currency ?? undefined);
}

export const STATUS_LABELS: Record<PrepaymentDisplayStatus, string> = {
  review: "To review",
  active: "Active",
  completed: "Completed",
  archived: "Archived",
};

// ─── Accruals ────────────────────────────────────────────────────────────────

export const ACCRUAL_STATUS_LABELS: Record<AccrualStatus, string> = {
  draft: "Draft",
  open: "Open",
  reversed: "Reversed",
  matched: "Matched",
  written_off: "Written off",
  archiving: "Archive incomplete",
  archived: "Archived",
};

/**
 * The form's default dates, as the backend's defaultAccrualDates (Q-A8): up to
 * the 10th the PREVIOUS month-end (a close runs early in the next month), else
 * this month's; the reversal is the next day. today: the user's "YYYY-MM-DD".
 */
export function defaultAccrualDates(today: string): { accrualDate: string; reversalDate: string } {
  const d = parseIso(today) ?? new Date();
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (d.getUTCDate() <= 10 ? 0 : 1), 0));
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  return { accrualDate: iso(end), reversalDate: iso(new Date(end.getTime() + 86_400_000)) };
}

/** Why an accrual's estimate / dates can't be saved, or "" (same rules as the API: INVALID_AMOUNT, INVALID_REVERSAL_DATE). */
export function accrualFieldsError(amount: string, accrualDate: string, reversalDate: string): string {
  const a = amount.trim();
  if (!/^\d+(\.\d{0,2})?$/.test(a) || !(Number(a) > 0)) return "The estimate must be more than 0, with up to 2 decimals.";
  if (!parseIso(accrualDate) || !parseIso(reversalDate)) return "Enter the accrual and reversal dates.";
  if (reversalDate.slice(0, 7) <= accrualDate.slice(0, 7)) return "The reversal date must be in a later month than the accrual date.";
  return "";
}

/** How many accruals are in each status (the sub-tabs). */
export function accrualCounts(accruals: PrepaymentDto[]): Record<AccrualStatus, number> {
  const counts: Record<AccrualStatus, number> = { draft: 0, open: 0, reversed: 0, matched: 0, written_off: 0, archiving: 0, archived: 0 };
  accruals.forEach((a) => a.accrualStatus && (counts[a.accrualStatus] += 1));
  return counts;
}

/** The actual (sum of matched bills), "—" before any match. */
export function accrualActualLabel(a: PrepaymentDto): string {
  return a.matches?.length ? formatMoney(a.actual ?? 0, a.currency) : "—";
}

/** actual − estimate with its sign ("+USD 200.00" = the bill was more), "—" before any match. */
export function varianceLabel(variance: number | null | undefined, currency?: string | null): string {
  if (variance == null) return "—";
  const sign = variance > 0 ? "+" : variance < 0 ? "−" : "";
  return `${sign}${formatMoney(Math.abs(variance), currency)}`;
}

/**
 * The Accruals tab's "Needs attention" strip, from the list (PRD C6):
 * flagged (reversed, no bill, reversal month over), each accrual's best
 * suggested bill, drafts to post, and the information line "n open accruals
 * at <month-end> totalling X" — what was in the books at the closing
 * month-end (accrued on or before it, reversing after it). `count` (the tab
 * badge) is the backend's needsAttention and never includes that last line:
 * every posted accrual is open until it reverses.
 */
export function accrualAttention(accruals: PrepaymentDto[], today: string) {
  const monthEnd = defaultAccrualDates(today).accrualDate;
  const open = accruals.filter(
    (a) => !["draft", "archived"].includes(a.accrualStatus ?? "") && (a.accrualDate ?? "") <= monthEnd && (a.reversalDate ?? "") > monthEnd,
  );
  return {
    flagged: accruals.filter((a) => a.flagged),
    suggested: accruals.flatMap((a) => {
      const best = a.candidates?.find((c) => c.suggested);
      return best ? [{ accrual: a, candidate: best }] : [];
    }),
    drafts: accruals.filter((a) => a.accrualStatus === "draft"),
    open: { monthEnd, count: open.length, total: open.reduce((t, a) => t + Math.round((a.estimate ?? 0) * 100), 0) / 100 },
    count: accruals.filter((a) => a.needsAttention).length,
  };
}
