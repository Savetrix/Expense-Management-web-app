"use client";

import { History } from "lucide-react";

import { RECENT_CHATS_ID } from "./RecentChats";

/** "History" in the chat box: goes down to the Recent chats section (round 2: no popup). */
export function ChatHistoryButton({ disabled = false }: { disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => {
        const section = document.getElementById(RECENT_CHATS_ID);
        section?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        section?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      }}
      disabled={disabled}
      className="inline-flex h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill px-[var(--space-sm)] text-body-sm text-content-primary/80 transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
    >
      <History size={16} strokeWidth={2} aria-hidden />
      <span className="hidden sm:inline">History</span>
      <span className="sr-only sm:hidden">Chat history</span>
    </button>
  );
}
