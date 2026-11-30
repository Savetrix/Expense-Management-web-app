"use client";

import { AlertTriangle, ArrowRight, CalendarClock, Check, FileText, Landmark, type LucideIcon, Receipt } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { authFetch } from "@/lib/authFetch";
import { orderCards, type PendingCard, type PendingKey } from "@/lib/dashboard/cards";
import { useAppSelector } from "@/store/hooks";


const META: Record<PendingKey, { title: string; noun: (n: number) => string; icon: LucideIcon }> = {
  invoices: { title: "Invoices", noun: (n) => (n === 1 ? "invoice to review" : "invoices to review"), icon: FileText },
  bank: { title: "Bank transactions", noun: (n) => (n === 1 ? "line to post" : "lines to post"), icon: Landmark },
  reimbursements: { title: "Reimbursements", noun: () => "waiting for your approval", icon: Receipt },
  monthEnd: { title: "Month end", noun: (n) => (n === 1 ? "schedule to review" : "schedules to review"), icon: CalendarClock },
};

type State = { status: "loading" } | { status: "error" } | { status: "ready"; cards: PendingCard[] };

/** "Needs your attention": one card per feature this person's role can use (GET /api/dashboard/summary). */
export function AttentionCards() {
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const [state, setState] = useState<State>({ status: "loading" });

  const load = useCallback(async () => {
    if (!qbConnectionId) return;
    setState({ status: "loading" });
    try {
      const res = await authFetch("/api/dashboard/summary", { headers: { "X-QB-Id": qbConnectionId } });
      const body = (await res.json().catch(() => null)) as { cards?: PendingCard[] } | null;
      setState(res.ok && Array.isArray(body?.cards) ? { status: "ready", cards: orderCards(body.cards) } : { status: "error" });
    } catch {
      setState({ status: "error" });
    }
  }, [qbConnectionId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === "loading") {
    return (
      <div className="grid grid-cols-2 gap-[var(--space-sm)] sm:gap-[var(--space-md)] lg:grid-cols-4" role="status" aria-label="Loading what needs your attention">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex min-h-[132px] flex-col justify-between rounded-lg border border-border bg-surface p-[var(--space-md)] shadow-sm sm:min-h-[148px] sm:p-[var(--space-lg)]">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-8 w-12" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-lg)] shadow-sm">
        <p className="text-body-sm text-content-primary/70">We couldn&apos;t load what needs your attention.</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  if (state.cards.length === 0) {
    return <p className="text-body-sm text-content-primary/70">Nothing here needs your role&apos;s attention.</p>;
  }

  return (
    <div className="grid grid-cols-2 gap-[var(--space-sm)] sm:gap-[var(--space-md)] lg:grid-cols-4">
      {state.cards.map((card) => {
        const meta = META[card.key];
        const Icon = meta.icon;
        const waiting = card.count !== null && card.count > 0;
        return (
          <Link
            key={card.key}
            href={card.href}
            className="group flex min-h-[132px] cursor-pointer flex-col justify-between gap-[var(--space-sm)] rounded-lg border border-border bg-surface p-[var(--space-md)] shadow-sm sm:min-h-[148px] sm:gap-[var(--space-md)] sm:p-[var(--space-lg)] transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="flex items-center gap-[var(--space-sm)] text-body-sm text-content-primary/70">
              <Icon size={16} strokeWidth={2} aria-hidden />
              {meta.title}
            </span>
            {card.count === null ? (
              <span className="flex items-center gap-[var(--space-xs)] text-body-sm text-content-primary">
                <AlertTriangle size={16} strokeWidth={2} className="shrink-0 text-status-danger-text" aria-hidden />
                Couldn&apos;t load
              </span>
            ) : waiting ? (
              <span>
                <span className="block text-h1 font-semibold tabular-nums text-content-primary">{card.count.toLocaleString()}</span>
                <span className="text-body-sm text-content-primary/70">{meta.noun(card.count)}</span>
              </span>
            ) : (
              <span className="flex items-center gap-[var(--space-xs)] text-body-sm text-content-primary">
                <Check size={16} strokeWidth={2.25} className="shrink-0 text-status-success-text" aria-hidden />
                All clear
              </span>
            )}
            <span className={`inline-flex items-center gap-[var(--space-xs)] text-body-sm font-semibold ${waiting ? "text-accent-text-on-bg" : "text-content-primary/70"}`}>
              {waiting ? "Go" : "Open"}
              <ArrowRight size={16} strokeWidth={2} className="transition-transform group-hover:translate-x-0.5" aria-hidden />
            </span>
          </Link>
        );
      })}
    </div>
  );
}
