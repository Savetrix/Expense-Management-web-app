"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { Skeleton } from "@/components/ui/Skeleton";
import type { BankWeek, DashboardCharts as Charts } from "@/lib/dashboard/cards";

import { money, shortDate, type SummaryState } from "./useDashboardSummary";

const MONTH = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const monthName = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));
const thisMonth = () => new Date().toISOString().slice(0, 7);

function ChartCard({ title, subtitle, href, children }: { title: string; subtitle: string; href?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-md)] shadow-sm sm:p-[var(--space-lg)]">
      <div className="flex items-start justify-between gap-[var(--space-sm)]">
        <div className="min-w-0">
          <h3 className="text-body-sm font-semibold text-content-primary">{title}</h3>
          <p className="text-body-sm text-content-primary/70">{subtitle}</p>
        </div>
        {href && (
          <Link
            href={href}
            aria-label={`Open ${title}`}
            className="-mr-[var(--space-xs)] -mt-[var(--space-xs)] flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-content-primary/70 transition-colors hover:bg-surface-alt hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <ArrowRight size={16} strokeWidth={2} aria-hidden />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="text-body-sm text-content-primary/70">{children}</p>;
}

function Legend({ items }: { items: { label: string; value: string; swatch: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-[var(--space-md)] gap-y-[var(--space-xs)] text-body-sm text-content-primary/70">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-[var(--space-xs)]">
          <span className={`h-2 w-2 shrink-0 rounded-full ${item.swatch}`} aria-hidden />
          {item.label}
          <span className="font-semibold tabular-nums text-content-primary">{item.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Bank lines by week: done (teal) under still to review (yellow, the app's "waiting" colour). */
function BankWeeks({ weeks }: { weeks: BankWeek[] }) {
  const done = weeks.reduce((n, w) => n + w.done, 0);
  const toReview = weeks.reduce((n, w) => n + w.toReview, 0);
  const max = Math.max(1, ...weeks.map((w) => w.done + w.toReview));
  if (done + toReview === 0) return <Quiet>No bank lines dated in the last 8 weeks.</Quiet>;
  return (
    <>
      <p className="text-h2 font-semibold tabular-nums text-content-primary">
        {toReview.toLocaleString()} <span className="text-body-sm font-normal text-content-primary/70">of {(done + toReview).toLocaleString()} still to review</span>
      </p>
      <div
        role="img"
        aria-label={`Bank lines per week: ${weeks.map((w) => `week of ${shortDate(w.weekStart)}, ${w.done} done, ${w.toReview} to review`).join("; ")}`}
        className="grid h-24 grid-cols-8 items-end gap-[var(--space-xs)]"
      >
        {weeks.map((w) => {
          const total = w.done + w.toReview;
          return (
            <div key={w.weekStart} className="flex h-full flex-col justify-end overflow-hidden rounded-t-sm" title={`Week of ${shortDate(w.weekStart)}: ${w.done} done, ${w.toReview} to review`}>
              {total === 0 ? (
                <div className="h-[2px] bg-surface-alt" />
              ) : (
                <>
                  <div className="bg-status-warning-text" style={{ height: `${(w.toReview / max) * 100}%` }} />
                  <div className="bg-accent" style={{ height: `${(w.done / max) * 100}%` }} />
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-between text-body-sm text-content-primary/70" aria-hidden>
        <span>{shortDate(weeks[0]?.weekStart ?? null)}</span>
        <span>This week</span>
      </div>
      <Legend
        items={[
          { label: "Done", value: done.toLocaleString(), swatch: "bg-accent" },
          { label: "To review", value: toReview.toLocaleString(), swatch: "bg-status-warning-text" },
        ]}
      />
    </>
  );
}

function Spend({ spend }: { spend: NonNullable<Charts["spend"]> }) {
  if (!spend.month) return <Quiet>Nothing posted yet. Spend shows here once invoices or bank lines are posted.</Quiet>;
  const max = Math.max(1, ...spend.accounts.map((a) => a.amount));
  return (
    <>
      <p className="text-h2 font-semibold tabular-nums text-content-primary">{money(spend.total, spend.currency)}</p>
      <ul className="flex flex-col gap-[var(--space-sm)]">
        {spend.accounts.map((a) => (
          <li key={a.id}>
            <div className="flex items-baseline justify-between gap-[var(--space-sm)] text-body-sm">
              <span className="truncate text-content-primary">{a.name}</span>
              <span className="shrink-0 font-semibold tabular-nums text-content-primary">{money(a.amount, null)}</span>
            </div>
            <div className="mt-[var(--space-xs)] h-2 rounded-pill bg-surface-alt" aria-hidden>
              <div className="h-2 rounded-pill bg-content-primary/40" style={{ width: `${Math.max((a.amount / max) * 100, 2)}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {spend.otherCurrencyLines > 0 && (
        <Quiet>
          {spend.otherCurrencyLines} {spend.otherCurrencyLines === 1 ? "line" : "lines"} in other currencies not included.
        </Quiet>
      )}
    </>
  );
}

function FilledIn({ filled }: { filled: NonNullable<Charts["filledIn"]> }) {
  if (filled.posted === 0) {
    return <Quiet>None yet. When ScanTrix is sure about a bank line, it fills it in. This shows how many you then posted without changes.</Quiet>;
  }
  const changed = filled.posted - filled.unchanged;
  const pct = Math.round((filled.unchanged / filled.posted) * 100);
  return (
    <>
      <p className="text-h2 font-semibold tabular-nums text-content-primary">
        {pct}% <span className="text-body-sm font-normal text-content-primary/70">posted without changes</span>
      </p>
      <div className="flex h-2 overflow-hidden rounded-pill bg-surface-alt" role="img" aria-label={`${filled.unchanged} of ${filled.posted} kept as filled in, ${changed} changed`}>
        <div className="bg-accent" style={{ width: `${pct}%` }} />
      </div>
      <Legend
        items={[
          { label: "Kept as filled in", value: filled.unchanged.toLocaleString(), swatch: "bg-accent" },
          { label: "Changed", value: changed.toLocaleString(), swatch: "bg-border-strong" },
        ]}
      />
    </>
  );
}

/**
 * The Dashboard charts (round 2, 30 Nov): bank lines done vs to review, spend
 * by GL account, and the lines ScanTrix filled in — across features, from data
 * ScanTrix keeps (src/lib/dashboard/charts.ts). A chart this person's role
 * can't see isn't shown.
 */
export function DashboardCharts({ state }: { state: SummaryState }) {
  if (state.status === "loading") {
    return (
      <>
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-lg)] shadow-sm" aria-hidden>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-24 w-full" />
          </div>
        ))}
      </>
    );
  }
  if (state.status === "error") return null; // The attention list above shows the error and Try again.

  const { bankWeeks, spend, filledIn } = state.charts;
  const spendSubtitle = !spend?.month
    ? "Posted invoices and bank lines"
    : spend.month === thisMonth()
      ? `${monthName(spend.month)}, posted invoices and bank lines`
      : `${monthName(spend.month)} (nothing posted this month yet)`;
  return (
    <>
      {bankWeeks && (
        <ChartCard title="Bank lines, last 8 weeks" subtitle="By bank date" href="/bank-transactions">
          <BankWeeks weeks={bankWeeks} />
        </ChartCard>
      )}
      {spend && (
        <ChartCard title="Spend by GL account" subtitle={spendSubtitle}>
          <Spend spend={spend} />
        </ChartCard>
      )}
      {filledIn && (
        <ChartCard title="Filled in by ScanTrix" subtitle="Bank lines ScanTrix coded by itself, then posted">
          <FilledIn filled={filledIn} />
        </ChartCard>
      )}
    </>
  );
}
