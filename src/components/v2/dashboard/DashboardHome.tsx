"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

import { BrandIcon } from "@/components/icons/BrandIcon";
import { ConnectAiDialog, CopyForAgentButton } from "@/components/v2/ai/ConnectAiDialog";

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
  const [connectOpen, setConnectOpen] = useState(false);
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
        {/* "Copy for your AI agent" (30 Nov): use ScanTrix from Claude, ChatGPT or Cursor through its MCP server. */}
        <div className="mx-auto flex max-w-full flex-wrap items-center justify-center gap-x-[var(--space-xs)] rounded-pill border border-border bg-surface px-[var(--space-sm)] shadow-sm">
          <span className="inline-flex items-center gap-[var(--space-sm)] px-[var(--space-sm)] text-body-sm text-content-primary/80">
            <span className="flex -space-x-1" aria-hidden>
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-surface">
                <BrandIcon name="claude" size={13} />
              </span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-surface">
                <BrandIcon name="cursor" size={12} monochrome />
              </span>
            </span>
            Use ScanTrix in your AI app
          </span>
          <CopyForAgentButton className="inline-flex min-h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill px-[var(--space-sm)] text-body-sm font-semibold text-accent-text-on-bg transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" />
          <button
            type="button"
            onClick={() => setConnectOpen(true)}
            className="inline-flex min-h-11 cursor-pointer items-center gap-[2px] rounded-pill px-[var(--space-sm)] text-body-sm text-content-primary/70 transition-colors hover:bg-surface-alt hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            More ways
            <ChevronRight size={16} strokeWidth={2} aria-hidden />
          </button>
        </div>
        <ConnectAiDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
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
