"use client";

import { useEffect, useState } from "react";

import { authFetch } from "@/lib/authFetch";
import type { DashboardCharts, PendingCard } from "@/lib/dashboard/cards";
import { useAppSelector } from "@/store/hooks";

export type SummaryState = { status: "loading" } | { status: "error" } | { status: "ready"; cards: PendingCard[]; charts: DashboardCharts };

type Loaded = { forId: string } & ({ status: "error" } | { status: "ready"; cards: PendingCard[]; charts: DashboardCharts });

async function fetchSummary(forId: string): Promise<Loaded> {
  try {
    const res = await authFetch("/api/dashboard/summary", { headers: { "X-QB-Id": forId } });
    const body = (await res.json().catch(() => null)) as { cards?: PendingCard[]; charts?: DashboardCharts } | null;
    return res.ok && Array.isArray(body?.cards) && body?.charts ? { forId, status: "ready", cards: body.cards, charts: body.charts } : { forId, status: "error" };
  } catch {
    return { forId, status: "error" };
  }
}

/** GET /api/dashboard/summary once per company: the attention rows and the charts come from one request. */
export function useDashboardSummary(): { state: SummaryState; reload: () => void } {
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    if (!qbConnectionId) return;
    let live = true;
    void fetchSummary(qbConnectionId).then((result) => {
      if (live) setLoaded(result);
    });
    return () => {
      live = false;
    };
  }, [qbConnectionId]);

  const reload = () => {
    if (!qbConnectionId) return;
    setReloading(true);
    void fetchSummary(qbConnectionId).then((result) => {
      // A Try again for a company the person has since left never replaces the new company's numbers.
      setLoaded((prev) => (prev && prev.forId !== result.forId ? prev : result));
      setReloading(false);
    });
  };

  // Another company's numbers are never shown while this one's load.
  const state: SummaryState = !loaded || loaded.forId !== qbConnectionId || reloading ? { status: "loading" } : loaded;
  return { state, reload };
}

/** "CAD 1,234.50" — the code first, as the rest of the app shows money. */
export function money(amount: number, currency?: string | null): string {
  const n = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${currency} ${n}` : n;
}

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/** "28 Oct" for a YYYY-MM-DD (read as a calendar day, so no time zone moves it). */
export function shortDate(value: string | null): string | null {
  if (!value) return null;
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(d.getTime()) ? null : DAY.format(d);
}
