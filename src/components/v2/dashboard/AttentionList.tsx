"use client";

import { AlertTriangle, ArrowRight, CalendarClock, Check, ChevronDown, FileText, Landmark, type LucideIcon, Receipt } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { orderCards, type PendingCard, type PendingItem, type PendingKey } from "@/lib/dashboard/cards";

import { money, shortDate, type SummaryState } from "./useDashboardSummary";

const META: Record<PendingKey, { feature: string; noun: (n: number) => string; icon: LucideIcon }> = {
  invoices: { feature: "Invoices", noun: (n) => (n === 1 ? "invoice to review" : "invoices to review"), icon: FileText },
  bank: { feature: "Bank transactions", noun: (n) => (n === 1 ? "bank line to post" : "bank lines to post"), icon: Landmark },
  reimbursements: { feature: "Reimbursements", noun: (n) => (n === 1 ? "reimbursement to approve" : "reimbursements to approve"), icon: Receipt },
  // Prepayments are the only month-end schedule type in ScanTrix so far.
  monthEnd: { feature: "Month end", noun: (n) => (n === 1 ? "prepayment to review" : "prepayments to review"), icon: CalendarClock },
};

/** A bank line keeps its sign (negative = money out): show money out plainly and money in with "+". */
function amountOf(key: PendingKey, item: PendingItem): string | null {
  if (item.amount === null) return null;
  if (key === "bank") return item.amount < 0 ? money(-item.amount, item.currency) : `+${money(item.amount, item.currency)}`;
  return money(item.amount, item.currency);
}

/** The row's most important detail: its two newest items. */
function detailOf(card: PendingCard): string {
  return card.items
    .slice(0, 2)
    .map((item) => [item.title, amountOf(card.key, item)].filter(Boolean).join(" "))
    .join(", ");
}

const ROW = "flex w-full min-h-14 items-center gap-[var(--space-md)] px-[var(--space-md)] py-[var(--space-sm)] sm:px-[var(--space-lg)]";

function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-alt text-content-primary" aria-hidden>
      <Icon size={16} strokeWidth={2} />
    </span>
  );
}

function Row({ card, onRetry }: { card: PendingCard; onRetry: () => void }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const meta = META[card.key];

  if (card.count === null) {
    return (
      <div className={ROW}>
        <IconTile icon={meta.icon} />
        <span className="min-w-0 flex-1">
          <span className="block text-body-sm text-content-primary/70">{meta.feature}</span>
          <span className="flex items-center gap-[var(--space-xs)] text-body text-content-primary">
            <AlertTriangle size={16} strokeWidth={2} className="shrink-0 text-status-danger-text" aria-hidden />
            Couldn&apos;t load this count
          </span>
        </span>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }

  const detail = detailOf(card);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={`${ROW} cursor-pointer text-left transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent`}
      >
        <IconTile icon={meta.icon} />
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-[var(--space-md)]">
          <span className="text-body font-semibold tabular-nums text-content-primary sm:w-60 sm:shrink-0">
            {card.count.toLocaleString()} {meta.noun(card.count)}
          </span>
          {detail && <span className="min-w-0 truncate text-body-sm text-content-primary/70">{detail}</span>}
        </span>
        <ChevronDown size={16} strokeWidth={2} className={`shrink-0 text-content-primary/70 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <div id={panelId} className="border-t border-border bg-page">
          <ul className="divide-y divide-border">
            {card.items.map((item) => {
              const amount = amountOf(card.key, item);
              const sub = [item.ref, shortDate(item.date)].filter(Boolean).join(" · ");
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    className="group flex min-h-11 items-center gap-[var(--space-md)] py-[var(--space-xs)] pl-[var(--space-md)] pr-[var(--space-md)] transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:pl-[calc(var(--space-lg)+32px+var(--space-md))] sm:pr-[var(--space-lg)]"
                  >
                    <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-[var(--space-sm)]">
                      <span className="truncate text-body-sm font-semibold text-content-primary">{item.title}</span>
                      {sub && <span className="truncate text-body-sm text-content-primary/70">{sub}</span>}
                    </span>
                    {amount && <span className="shrink-0 text-body-sm font-semibold tabular-nums text-content-primary">{amount}</span>}
                    <ArrowRight size={16} strokeWidth={2} className="shrink-0 text-content-primary/70 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
          <Link
            href={card.href}
            className="flex min-h-11 items-center gap-[var(--space-xs)] border-t border-border px-[var(--space-md)] text-body-sm font-semibold text-accent-text-on-bg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:pl-[calc(var(--space-lg)+32px+var(--space-md))]"
          >
            {card.count > card.items.length ? `See all ${card.count.toLocaleString()} in ${meta.feature}` : `Open ${meta.feature}`}
            <ArrowRight size={16} strokeWidth={2} aria-hidden />
          </Link>
        </div>
      )}
    </div>
  );
}

const FRAME = "overflow-hidden rounded-lg border border-border bg-surface shadow-sm";

/**
 * "Needs your attention" (round 2, 30 Nov): one row per feature with work
 * waiting — the count and the two newest items. A row opens in place and
 * lists the items, each a link. A feature with nothing waiting has no row;
 * with nothing waiting anywhere, one "All clear" line.
 */
export function AttentionList({ state, onRetry }: { state: SummaryState; onRetry: () => void }) {
  if (state.status === "loading") {
    return (
      <div className={`${FRAME} divide-y divide-border`} role="status" aria-label="Loading what needs your attention">
        {[0, 1, 2].map((i) => (
          <div key={i} className={ROW}>
            <Skeleton className="h-8 w-8" />
            <Skeleton className="h-4 w-36" />
            <Skeleton className="hidden h-4 flex-1 sm:block" />
          </div>
        ))}
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div role="alert" className={`${FRAME} ${ROW} justify-between`}>
        <p className="text-body-sm text-content-primary/70">We couldn&apos;t load what needs your attention.</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }

  const rows = orderCards(state.cards);
  if (rows.length === 0) {
    return (
      <div className={`${FRAME} ${ROW}`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-status-success-bg" aria-hidden>
          <Check size={16} strokeWidth={2.25} className="text-status-success-text" />
        </span>
        <p className="text-body text-content-primary">
          <span className="font-semibold">All clear.</span> <span className="text-content-primary/70">Nothing needs your attention right now.</span>
        </p>
      </div>
    );
  }

  return (
    <div className={`${FRAME} divide-y divide-border`}>
      {rows.map((card) => (
        <Row key={card.key} card={card} onRetry={onRetry} />
      ))}
    </div>
  );
}

/** "84 items" for the section heading; null while loading or when a count is missing. */
export function waitingTotal(state: SummaryState): number | null {
  if (state.status !== "ready" || state.cards.some((c) => c.count === null)) return null;
  return state.cards.reduce((n, c) => n + (c.count ?? 0), 0);
}
