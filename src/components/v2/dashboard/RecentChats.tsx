"use client";

import { MessageSquare, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { confirmDialog } from "@/lib/dialogManager";
import { deleteConversation, fetchConversations, openConversation } from "@/store/chat/chatApi";
import { useAppDispatch, useAppSelector } from "@/store/hooks";

export const RECENT_CHATS_ID = "recent-chats";
const SHOWN = 5;

function when(timestamp: number): string {
  const then = new Date(timestamp);
  const today = new Date();
  return then.toDateString() === today.toDateString()
    ? then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : then.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * Recent chats (round 2, 30 Nov), at the bottom of the Dashboard instead of a
 * popup: it never pushes the charts or the attention list down. The same saved
 * history as the header chat panel (one list per person and company). Opening
 * one puts it back in the chat box at the top of the page.
 */
export function RecentChats({ onOpened }: { onOpened: () => void }) {
  const dispatch = useAppDispatch();
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const conversations = useAppSelector((state) => state.chat.conversations);
  const status = useAppSelector((state) => state.chat.historyStatus);
  const error = useAppSelector((state) => state.chat.openError ?? state.chat.historyError);
  const [all, setAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (qbConnectionId) void dispatch(fetchConversations());
  }, [dispatch, qbConnectionId]);

  const open = async (id: string) => {
    setBusyId(id);
    try {
      const result = await dispatch(openConversation(id));
      if (openConversation.fulfilled.match(result)) onOpened();
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    const confirmed = await confirmDialog({
      title: "Delete this conversation?",
      message: "It will be removed from your chat history. This can't be undone.",
      confirmLabel: "Delete",
      tone: "destructive",
    });
    if (!confirmed) return;
    setBusyId(id);
    try {
      await dispatch(deleteConversation(id));
    } finally {
      setBusyId(null);
    }
  };

  const shown = all ? conversations : conversations.slice(0, SHOWN);
  return (
    <section id={RECENT_CHATS_ID} aria-labelledby="recent-chats-heading" className="flex scroll-mt-[var(--space-lg)] flex-col gap-[var(--space-sm)]">
      <h2 id="recent-chats-heading" className="text-body-sm font-semibold text-content-primary">
        Recent chats
      </h2>
      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        {status === "loading" && conversations.length === 0 ? (
          <div className="flex flex-col gap-[var(--space-md)] p-[var(--space-lg)]" role="status" aria-label="Loading your chats">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : status === "error" && conversations.length === 0 ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-[var(--space-md)] p-[var(--space-md)] sm:px-[var(--space-lg)]">
            <p className="text-body-sm text-content-primary/70">We couldn&apos;t load your chats.</p>
            <Button variant="outline" size="sm" onClick={() => void dispatch(fetchConversations())}>
              Try again
            </Button>
          </div>
        ) : conversations.length === 0 ? (
          <p className="p-[var(--space-md)] text-body-sm text-content-primary/70 sm:px-[var(--space-lg)]">Your chats with ScanTrix show here.</p>
        ) : (
          <>
            {error && (
              <p role="alert" className="border-b border-border px-[var(--space-md)] py-[var(--space-sm)] text-body-sm text-content-primary sm:px-[var(--space-lg)]">
                {error}
              </p>
            )}
            <ul className="divide-y divide-border">
              {shown.map((c) => (
                <li key={c.id} className="flex items-center gap-[var(--space-xs)] pr-[var(--space-xs)] sm:pr-[var(--space-sm)]">
                  <button
                    type="button"
                    onClick={() => void open(c.id)}
                    disabled={busyId !== null}
                    className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-[var(--space-md)] px-[var(--space-md)] py-[var(--space-xs)] text-left transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-wait sm:px-[var(--space-lg)]"
                  >
                    <MessageSquare size={16} strokeWidth={2} className="shrink-0 text-content-primary/70" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-body-sm text-content-primary">{busyId === c.id ? "Opening…" : c.title}</span>
                    <span className="shrink-0 text-body-sm tabular-nums text-content-primary/70">{when(c.updatedAt)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(c.id)}
                    disabled={busyId !== null}
                    aria-label={`Delete “${c.title}”`}
                    className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-content-primary/70 transition-colors hover:bg-surface-alt hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait"
                  >
                    <Trash2 size={16} strokeWidth={2} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            {conversations.length > SHOWN && (
              <button
                type="button"
                onClick={() => setAll((v) => !v)}
                className="flex min-h-11 w-full cursor-pointer items-center border-t border-border px-[var(--space-md)] text-body-sm font-semibold text-accent-text-on-bg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-[var(--space-lg)]"
              >
                {all ? "Show fewer" : `Show all ${conversations.length}`}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
