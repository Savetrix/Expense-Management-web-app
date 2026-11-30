"use client";

import { useMemo } from "react";

import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { computeTopVendors } from "@/lib/topVendors";
import { WEEKLY_SCAN_WEEKS, computeWeeklyScans } from "@/lib/weeklyScans";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoices } from "@/store/invoice/invoiceApi";

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function ChartCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col rounded-lg border border-border bg-surface p-[var(--space-lg)] shadow-sm">
      <h3 className="text-body-sm font-semibold text-content-primary">{title}</h3>
      <p className="text-body-sm text-content-primary/70">{subtitle}</p>
      <div className="mt-[var(--space-lg)] flex flex-1 flex-col">{children}</div>
    </section>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="my-auto py-[var(--space-lg)] text-center text-body-sm text-content-primary/70">{children}</p>;
}

/** Top vendors and weekly scans, from the invoices already loaded for the company (the same lists the Invoices screen shows). */
export function DashboardCharts() {
  const dispatch = useAppDispatch();
  const { invoices, loading, error, lastFetchedAt } = useAppSelector((state) => state.invoice);
  const top = useMemo(() => computeTopVendors(invoices), [invoices]);
  const weekly = useMemo(() => computeWeeklyScans(invoices, lastFetchedAt ?? undefined), [invoices, lastFetchedAt]);
  const firstLoad = loading && lastFetchedAt === null;

  if (error && lastFetchedAt === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-lg)] shadow-sm">
        <p className="text-body-sm text-content-primary/70">We couldn&apos;t load your invoices for the charts.</p>
        <Button variant="outline" size="sm" onClick={() => void dispatch(getInvoices())}>
          Try again
        </Button>
      </div>
    );
  }

  const max = top.vendors[0]?.total || 0;
  return (
    <div className="grid grid-cols-1 gap-[var(--space-md)] md:grid-cols-2">
      <ChartCard title="Top vendors" subtitle={top.scopedToMonth ? "Posted spend this month" : "Posted spend, all time"}>
        {firstLoad ? (
          <div className="flex flex-col gap-[var(--space-md)]" aria-hidden>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ) : top.vendors.length === 0 ? (
          <Quiet>No posted invoices yet. Vendors show here once invoices are posted.</Quiet>
        ) : (
          <ul className="flex flex-col gap-[var(--space-md)]">
            {top.vendors.map(({ vendor, total, currency }) => {
              const amount = `${currency} ${total.toLocaleString(undefined, { maximumFractionDigits: 0 })}`.trim();
              const pct = max > 0 ? Math.max(Math.round((total / max) * 100), 4) : 4;
              return (
                <li key={`${vendor}-${currency}`}>
                  <div className="flex items-baseline justify-between gap-[var(--space-sm)] text-body-sm">
                    <span className="truncate text-content-primary">{vendor}</span>
                    <span className="shrink-0 font-semibold tabular-nums text-content-primary">{amount}</span>
                  </div>
                  <div className="mt-[var(--space-xs)] h-2 rounded-pill bg-surface-alt" aria-hidden>
                    <div className="h-2 rounded-pill bg-accent" style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </ChartCard>

      <ChartCard title="Weekly scans" subtitle={`Invoices scanned, last ${WEEKLY_SCAN_WEEKS} weeks`}>
        {firstLoad ? (
          <Skeleton className="h-36 w-full" />
        ) : weekly.total === 0 ? (
          <Quiet>No invoices scanned in the last {WEEKLY_SCAN_WEEKS} weeks.</Quiet>
        ) : (
          <div
            role="img"
            aria-label={`Invoices scanned per week: ${weekly.buckets.map((b) => `week of ${DAY.format(b.weekStart)}, ${b.count}`).join("; ")}`}
            className="mt-auto grid grid-cols-5 items-end gap-[var(--space-sm)]"
          >
            {weekly.buckets.map((bucket) => (
              <div key={bucket.weekStart.toISOString()} className="flex flex-col items-center gap-[var(--space-xs)]">
                <span className="text-body-sm font-semibold tabular-nums text-content-primary">{bucket.count}</span>
                <div className="flex h-28 w-full items-end">
                  <div
                    className={`w-full rounded-t-md ${bucket.count > 0 ? "bg-accent" : "bg-surface-alt"}`}
                    style={{ height: `${Math.max((bucket.count / weekly.max) * 100, 3)}%` }}
                  />
                </div>
                <span className="text-body-sm text-content-primary/70">{DAY.format(bucket.weekStart)}</span>
              </div>
            ))}
          </div>
        )}
      </ChartCard>
    </div>
  );
}
