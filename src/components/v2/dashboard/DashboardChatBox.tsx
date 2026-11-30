"use client";

import { ArrowUp, RotateCcw } from "lucide-react";
import { KeyboardEvent, useEffect, useRef, useState } from "react";

import { ChatMessage } from "@/components/chatbot/ChatMessage";
import { useChatConversation } from "@/components/chatbot/useChatConversation";
import { Button } from "@/components/ui/Button";

// One tap sends these (30 Nov). Each one is something the chat can answer
// today: the pending summary, a team invite (it asks for the name and email),
// and the spend total.
export const DASHBOARD_PROMPTS = ["What's pending today?", "Add a team member", "How much did I spend this month?"] as const;

/**
 * The Dashboard's chat box: the same conversation as the header chat panel
 * (Redux state.chat), shown as the page's main element.
 */
export function DashboardChatBox({ companyName }: { companyName?: string }) {
  const chat = useChatConversation(companyName);
  const [input, setInput] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const hasMessages = chat.messages.length > 0;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [chat.messages]);

  const submit = (text: string) => {
    const message = text.trim();
    if (!message || chat.streaming || !chat.ready) return;
    setInput("");
    void chat.send(message);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(input);
    }
  };

  return (
    <div className="flex flex-col gap-[var(--space-md)]">
      <section aria-label="Ask ScanTrix" className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm focus-within:border-border-strong">
        {hasMessages && (
          <div ref={listRef} className="flex max-h-[44vh] flex-col gap-[var(--space-md)] overflow-y-auto border-b border-border p-[var(--space-lg)]" aria-live="polite">
            {chat.messages.map((message) => (
              <ChatMessage key={message.id} message={message} />
            ))}
            {chat.status === "error" && chat.error && (
              <p role="alert" className="text-body-sm text-status-danger-text">
                {chat.error}
              </p>
            )}
          </div>
        )}
        <div className="p-[var(--space-md)] sm:p-[var(--space-lg)]">
          <label htmlFor="dashboard-chat" className="sr-only">
            Ask ScanTrix a question, or ask it to make a change
          </label>
          <textarea
            id="dashboard-chat"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
            disabled={!chat.ready}
            rows={hasMessages ? 2 : 3}
            placeholder="Ask about your invoices, vendors or spend, or tell ScanTrix what to do…"
            className="w-full resize-none bg-transparent text-body-sm text-content-primary outline-none placeholder:text-content-primary/70 disabled:opacity-60"
          />
          <div className="mt-[var(--space-sm)] flex items-end justify-between gap-[var(--space-sm)]">
            <p className="min-w-0 text-body-sm text-content-primary/70">
              {companyName ? `Answers cover ${companyName}.` : "Answers cover the company you picked."} Changes always ask you first.
            </p>
            <div className="flex shrink-0 items-center gap-[var(--space-sm)]">
              {hasMessages && (
                <Button variant="outline" size="sm" className="min-w-11" onClick={chat.newChat} disabled={chat.streaming} aria-label="Start a new chat">
                  <RotateCcw size={16} strokeWidth={2} />
                  <span className="hidden sm:inline">New chat</span>
                </Button>
              )}
              <Button size="sm" className="min-w-11" onClick={() => submit(input)} loading={chat.streaming} disabled={!input.trim() || !chat.ready} aria-label="Send">
                <ArrowUp size={18} strokeWidth={2.25} />
              </Button>
            </div>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap gap-[var(--space-sm)]" aria-label="Example questions">
        {DASHBOARD_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => submit(prompt)}
            disabled={chat.streaming || !chat.ready}
            className="min-h-11 cursor-pointer rounded-pill border border-border bg-surface px-[var(--space-md)] text-body-sm text-content-primary transition-colors hover:border-border-strong hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
