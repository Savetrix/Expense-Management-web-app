"use client";

import { BellRing, ChevronRight } from "lucide-react";
import { useState } from "react";

import { AiAppLogos, ConnectAiDialog, CopyForAgentButton } from "@/components/v2/ai/ConnectAiDialog";
import { capitalizeWords } from "@/lib/textFormat";
import { useAppSelector } from "@/store/hooks";

import { AttentionList, waitingTotal } from "./AttentionList";
import { ConnectionBanner } from "./ConnectionBanner";
import { DashboardChatBox } from "./DashboardChatBox";
import { DashboardCharts } from "./DashboardCharts";
import { RecentChats } from "./RecentChats";
import { SectionHeading } from "./SectionHeading";
import { useDashboardSummary } from "./useDashboardSummary";

function timeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const TODAY = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const COLUMNS = "flex flex-col gap-[var(--space-lg)] lg:grid lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_420px]";

/**
 * The new Dashboard (switch "newDashboard"). Round 2 (30 Nov, Saurabh): full
 * width and full of real information — the chat and what needs attention on
 * the left, charts across features on the right, recent chats at the bottom
 * where they never push anything down.
 */
export function DashboardHome() {
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const connections = useAppSelector((state) => state.quickBooks.connections);
  const user = useAppSelector((state) => state.auth.user);
  const company = connections.find((c) => c._id === qbConnectionId)?.name;
  const role = connections.find((c) => c._id === qbConnectionId)?.role;
  const [connectOpen, setConnectOpen] = useState(false);
  const { state, reload } = useDashboardSummary();
  const name = capitalizeWords(user?.data?.user?.firstName || user?.data?.user?.email?.split("@")[0] || "there");
  const total = waitingTotal(state);

  const backToChat = () => {
    const box = document.getElementById("dashboard-chat");
    box?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    box?.focus({ preventScroll: true });
  };

  return (
    <div className="flex w-full flex-col gap-[var(--space-lg)] px-[var(--space-md)] pb-[var(--space-xxl)] pt-[var(--space-lg)] sm:px-[var(--space-lg)]">
      <header>
        {/* Rendered on the server too, so the hour and day can differ from the browser's. */}
        <h1 className="text-h2 font-semibold text-content-primary" suppressHydrationWarning>
          {timeOfDayGreeting()}, {name}
        </h1>
        <p className="text-body-sm text-content-primary/70" suppressHydrationWarning>
          {TODAY.format(new Date())}
        </p>
      </header>

      {/* A broken or missing accounting connection, with one click to fix it (as on the old Dashboard). */}
      <ConnectionBanner />

      <div className={`${COLUMNS} lg:items-start`}>
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-[var(--space-lg)]">
          {role !== "contributor" && <DashboardChatBox companyName={company} waitingWork={state.status === "ready" ? state.cards : null} onChanged={reload} />}

          {/* "Copy for your AI agent" (30 Nov): use ScanTrix from Claude, ChatGPT, Cursor and more through its MCP server. */}
          <div className="flex flex-wrap items-center gap-x-[var(--space-sm)] gap-y-[var(--space-xs)] rounded-lg border border-border bg-surface px-[var(--space-md)] py-[var(--space-xs)] shadow-sm">
            <AiAppLogos />
            <span className="min-w-[10rem] flex-1 text-body-sm text-content-primary/80">Use ScanTrix in your AI app</span>
            <span className="flex items-center gap-[var(--space-xs)]">
              <CopyForAgentButton className="inline-flex min-h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-md px-[var(--space-sm)] text-body-sm font-semibold text-accent-text-on-bg transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" />
              <button
                type="button"
                onClick={() => setConnectOpen(true)}
                className="inline-flex min-h-11 cursor-pointer items-center gap-[2px] rounded-md px-[var(--space-sm)] text-body-sm text-content-primary/70 transition-colors hover:bg-surface-alt hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                More ways
                <ChevronRight size={16} strokeWidth={2} aria-hidden />
              </button>
            </span>
          </div>
          <ConnectAiDialog open={connectOpen} onClose={() => setConnectOpen(false)} />

          <section aria-labelledby="attention-heading" className="flex flex-col gap-[var(--space-sm)]">
            <SectionHeading id="attention-heading" icon={BellRing} count={total !== null && total > 0 ? `${total.toLocaleString()} waiting` : null} live>
              Needs your attention
            </SectionHeading>
            <AttentionList state={state} onRetry={reload} />
          </section>

          {/* Contributors have no chat (M-35), so no saved chats either. */}
          {role !== "contributor" && (
            <div className="order-last lg:order-none">
              <RecentChats onOpened={backToChat} />
            </div>
          )}
        </div>

        <aside aria-label="At a glance" className="flex min-w-0 flex-col gap-[var(--space-md)]">
          <DashboardCharts state={state} />
        </aside>
      </div>
    </div>
  );
}
