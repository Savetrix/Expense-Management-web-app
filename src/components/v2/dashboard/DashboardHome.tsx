"use client";

import { useEffect } from "react";

import { capitalizeWords } from "@/lib/textFormat";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoices } from "@/store/invoice/invoiceApi";

import { AttentionCards } from "./AttentionCards";
import { DashboardChatBox } from "./DashboardChatBox";
import { DashboardCharts } from "./DashboardCharts";

function timeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * The new Dashboard (30 Nov, per-company switch "newDashboard"): the chat
 * first, then what needs the person's attention, then two light charts. The
 * old top row (upload, status counts, pending review, sync) is on Invoices.
 */
export function DashboardHome() {
  const dispatch = useAppDispatch();
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const connections = useAppSelector((state) => state.quickBooks.connections);
  const user = useAppSelector((state) => state.auth.user);
  const company = connections.find((c) => c._id === qbConnectionId)?.name;
  const name = capitalizeWords(user?.data?.user?.firstName || user?.data?.user?.email?.split("@")[0] || "there");

  useEffect(() => {
    if (qbConnectionId) void dispatch(getInvoices());
  }, [dispatch, qbConnectionId]);

  return (
    <div className="mx-auto w-full max-w-5xl px-[var(--space-md)] pb-[var(--space-xxl)] sm:px-[var(--space-lg)]">
      <section className="mx-auto flex min-h-[64vh] w-full max-w-3xl flex-col justify-center gap-[var(--space-lg)] py-[var(--space-xl)]">
        <div className="text-center">
          {/* Rendered on the server too, so the hour can differ from the browser's. */}
          <h1 className="text-h1 font-semibold text-content-primary" suppressHydrationWarning>
            {timeOfDayGreeting()}, {name}
          </h1>
          <p className="mt-[var(--space-xs)] text-body text-content-primary/70">Ask ScanTrix anything, or tell it what to do.</p>
        </div>
        <DashboardChatBox companyName={company} />
      </section>

      <section aria-labelledby="attention-heading" className="flex flex-col gap-[var(--space-md)]">
        <h2 id="attention-heading" className="text-body-sm font-semibold text-content-primary">
          Needs your attention
        </h2>
        <AttentionCards />
      </section>

      <section aria-labelledby="charts-heading" className="mt-[var(--space-xxl)] flex flex-col gap-[var(--space-md)]">
        <h2 id="charts-heading" className="text-body-sm font-semibold text-content-primary">
          Invoices at a glance
        </h2>
        <DashboardCharts />
      </section>
    </div>
  );
}
