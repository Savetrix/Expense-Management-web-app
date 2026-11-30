"use client";

import { History } from "lucide-react";
import { useState } from "react";

import { ChatHistoryList } from "@/components/chatbot/ChatHistoryList";
import { Modal } from "@/components/v2/ui";
import { confirmDialog } from "@/lib/dialogManager";
import { deleteConversation, fetchConversations, openConversation } from "@/store/chat/chatApi";
import { useAppDispatch, useAppSelector } from "@/store/hooks";

/**
 * Past conversations for the Dashboard chat box (30 Nov): the same saved
 * history as the header chat panel (one list per person and company, kept on
 * the server). Picking one reopens it in the box, as in ChatGPT or Claude.
 */
export function ChatHistoryButton({ disabled = false }: { disabled?: boolean }) {
  const dispatch = useAppDispatch();
  const conversations = useAppSelector((state) => state.chat.conversations);
  const status = useAppSelector((state) => state.chat.historyStatus);
  const historyError = useAppSelector((state) => state.chat.historyError);
  const openError = useAppSelector((state) => state.chat.openError);
  const [open, setOpen] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = () => void dispatch(fetchConversations());

  const select = async (id: string) => {
    setOpeningId(id);
    try {
      const result = await dispatch(openConversation(id));
      // Stay on the list when it fails, so the error shows next to the row.
      if (openConversation.fulfilled.match(result)) setOpen(false);
    } finally {
      setOpeningId(null);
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
    setDeletingId(id);
    try {
      await dispatch(deleteConversation(id));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          load();
        }}
        disabled={disabled}
        className="inline-flex h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill px-[var(--space-sm)] text-body-sm text-content-primary/80 transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        <History size={16} strokeWidth={2} aria-hidden />
        <span className="hidden sm:inline">History</span>
        <span className="sr-only sm:hidden">Chat history</span>
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Your chats" widthClassName="max-w-lg">
        <div className="-mx-[var(--space-sm)] max-h-[60vh] overflow-y-auto">
          <ChatHistoryList
            conversations={conversations}
            status={status}
            error={openError ?? historyError}
            openingId={openingId}
            deletingId={deletingId}
            onSelect={(id) => void select(id)}
            onDelete={(id) => void remove(id)}
            onRetry={load}
          />
        </div>
      </Modal>
    </>
  );
}
