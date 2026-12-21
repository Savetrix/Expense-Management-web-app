"use client";

import { ArrowUp, Building2, RotateCcw, Sparkles, Square } from "lucide-react";
import { KeyboardEvent, useEffect, useRef, useState } from "react";

import { useChatConversation } from "@/components/chatbot/useChatConversation";
import type { PendingCard } from "@/lib/dashboard/cards";

import { ChatMarkdown } from "./ChatMarkdown";
import { SectionHeading } from "./SectionHeading";
import { AssistantMark, ChatThinking } from "./ChatThinking";
import { SUGGESTIONS, WHAT_CAN_YOU_DO, pickSuggestions, shuffled } from "./chatSuggestions";

// Shown one after another in the empty box, as ideas.
const EXAMPLES = ["What's pending today?", "How much did we spend this month?", "Show invoices that failed to post", "Add a team member"];
const EXAMPLE_MS = 3600;
const MAX_INPUT_PX = 200;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** An answer that arrived while the box was open types itself out; older ones show at once. */
function useReveal(text: string, animate: boolean): string {
  const [shown, setShown] = useState(0);
  const still = !animate || reducedMotion();
  useEffect(() => {
    if (still) return;
    let frame = 0;
    let count = 0;
    const perFrame = Math.max(3, Math.ceil(text.length / 45));
    const tick = () => {
      count = Math.min(text.length, count + perFrame);
      setShown(count);
      if (count < text.length) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, still]);
  return still ? text : text.slice(0, shown);
}

function AssistantMessage({ text, animate }: { text: string; animate: boolean }) {
  const shown = useReveal(text, animate);
  return (
    <div className="st-rise flex items-start gap-[var(--space-sm)]">
      <AssistantMark />
      <div className="min-w-0 flex-1 pt-[4px] text-body text-content-primary">
        <ChatMarkdown text={shown} />
      </div>
    </div>
  );
}

function UserMessage({ text }: { text: string }) {
  return (
    <div className="st-rise flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-surface-alt px-[var(--space-md)] py-[var(--space-sm)] text-body text-content-primary">{text}</p>
    </div>
  );
}

/**
 * The Dashboard's chat box: the same conversation as the header chat panel
 * (Redux state.chat), as the page's main element. The border's teal light
 * (globals.css .st-composer) circles slowly while the box has focus and
 * quickly while ScanTrix works.
 */
export function DashboardChatBox({ companyName, waitingWork = null, onChanged }: { companyName?: string; waitingWork?: PendingCard[] | null; onChanged?: () => void }) {
  const chat = useChatConversation(companyName, onChanged);
  // A new order on each visit (this page renders only in the browser, after sign-in).
  const [order] = useState(() => shuffled(SUGGESTIONS));
  const prompts = [...pickSuggestions(order, waitingWork), WHAT_CAN_YOU_DO];
  const [input, setInput] = useState("");
  const [focused, setFocused] = useState(false);
  const [example, setExample] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Answers that arrive while this box is open type themselves out; ones from
  // history show at once. A message id carries its creation time (chatTurn.ts newMessageId).
  const [openedAt] = useState(() => Date.now());
  const arrivedHere = (id: string) => Number(id.split("-")[1]) >= openedAt;
  const hasMessages = chat.messages.length > 0;
  const last = chat.messages[chat.messages.length - 1];
  const waiting = chat.streaming && last?.role === "assistant" && !last.content;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" });
  }, [chat.messages, waiting]);

  useEffect(() => {
    if (input || focused || reducedMotion()) return;
    const timer = setInterval(() => setExample((i) => (i + 1) % EXAMPLES.length), EXAMPLE_MS);
    return () => clearInterval(timer);
  }, [input, focused]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const grow = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_PX)}px`;
  };

  const submit = (text: string) => {
    const message = text.trim();
    if (!message || chat.streaming || !chat.ready) return;
    setInput("");
    requestAnimationFrame(grow);
    void chat.send(message);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit(input);
    }
  };

  return (
    <div className="flex flex-col gap-[var(--space-md)]">
      <div className="st-composer" data-working={chat.streaming ? "true" : undefined}>
        <section aria-label="Ask ScanTrix" className="relative overflow-hidden rounded-[16.5px] bg-surface">
          {hasMessages && (
            <div ref={listRef} className="flex max-h-[52vh] flex-col gap-[var(--space-lg)] overflow-y-auto px-[var(--space-lg)] pb-[var(--space-md)] pt-[var(--space-lg)]">
              {chat.messages.map((message) =>
                message.role === "user" ? (
                  <UserMessage key={message.id} text={message.content} />
                ) : message.content ? (
                  <AssistantMessage key={message.id} text={message.content} animate={arrivedHere(message.id)} />
                ) : chat.streaming ? (
                  <ChatThinking key={message.id} step={chat.step} />
                ) : null,
              )}
              {chat.status === "error" && chat.error && (
                <div role="alert" className="st-rise flex flex-wrap items-center justify-between gap-[var(--space-sm)] rounded-md border border-status-danger-border bg-status-danger-bg px-[var(--space-md)] py-[var(--space-xs)] text-body-sm text-content-primary">
                  <span className="py-[var(--space-xs)]">{chat.error}</span>
                  {chat.retry && (
                    <button
                      type="button"
                      onClick={chat.retry}
                      className="inline-flex min-h-11 cursor-pointer items-center rounded-md px-[var(--space-sm)] font-semibold text-content-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      Try again
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className={`relative px-[var(--space-lg)] pt-[var(--space-md)] ${hasMessages ? "border-t border-border" : "pt-[var(--space-lg)]"}`}>
            <label htmlFor="dashboard-chat" className="sr-only">
              Ask ScanTrix a question, or ask it to make a change
            </label>
            {!input && !focused && (
              <kbd aria-hidden className="pointer-events-none absolute right-[var(--space-lg)] top-[var(--space-lg)] hidden h-6 min-w-6 items-center justify-center rounded-md border border-border px-[6px] font-sans text-body-sm text-content-primary/70 md:inline-flex" title="Press / to type">
                /
              </kbd>
            )}
            {!input && (
              <span aria-hidden className={`pointer-events-none absolute left-[var(--space-lg)] top-[var(--space-lg)] line-clamp-2 text-body leading-relaxed text-content-primary/60 ${focused ? "right-[var(--space-lg)]" : "right-[calc(var(--space-lg)+40px)]"}`}>
                {focused || hasMessages ? (
                  "Ask a follow-up, or anything else…"
                ) : (
                  <span key={example} className="st-fade inline-block">
                    Ask anything, like “{EXAMPLES[example]}”
                  </span>
                )}
              </span>
            )}
            <textarea
              id="dashboard-chat"
              ref={inputRef}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                grow();
              }}
              onKeyDown={onKeyDown}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              disabled={!chat.ready}
              rows={hasMessages ? 1 : 3}
              className={`block w-full resize-none bg-transparent text-body leading-relaxed text-content-primary outline-none disabled:opacity-60 ${hasMessages ? "min-h-[28px]" : "min-h-[84px]"} ${!hasMessages ? "mt-[2px]" : ""}`}
            />
          </div>

          <div className="flex items-center justify-between gap-[var(--space-sm)] px-[var(--space-md)] pb-[var(--space-md)] pt-[var(--space-sm)]">
            <div className="flex min-w-0 items-center gap-[var(--space-sm)] pl-[var(--space-sm)]">
              {companyName && (
                <span className="inline-flex min-w-0 items-center gap-[var(--space-xs)] rounded-pill bg-surface-alt px-[var(--space-sm)] py-[2px] text-body-sm text-content-primary/80" title="Answers cover this company">
                  <Building2 size={14} strokeWidth={2} className="shrink-0" aria-hidden />
                  <span className="truncate">{companyName}</span>
                </span>
              )}
              <span className="hidden truncate text-body-sm text-content-primary/70 md:inline">Changes always ask you first.</span>
            </div>
            <div className="flex shrink-0 items-center gap-[var(--space-xs)]">
              {hasMessages && (
                <button
                  type="button"
                  onClick={chat.newChat}
                  disabled={chat.streaming}
                  className="inline-flex h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill px-[var(--space-sm)] text-body-sm text-content-primary/80 transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw size={16} strokeWidth={2} aria-hidden />
                  <span className="hidden sm:inline">New chat</span>
                  <span className="sr-only sm:hidden">New chat</span>
                </button>
              )}
              {chat.streaming ? (
                <button
                  type="button"
                  onClick={chat.stop}
                  aria-label="Stop"
                  title="Stop"
                  className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full bg-content-primary text-surface transition-transform hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                >
                  <Square size={14} strokeWidth={0} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => submit(input)}
                  disabled={!input.trim() || !chat.ready}
                  aria-label="Send"
                  title="Send (Enter)"
                  // The brand green, with the dark text the primary Button uses (white fails contrast on it).
                  className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full bg-accent text-accent-ink shadow-sm transition-[transform,opacity,background-color] hover:scale-[1.04] hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none disabled:hover:scale-100 disabled:hover:bg-accent"
                >
                  <ArrowUp size={20} strokeWidth={2.25} />
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      <section aria-labelledby="suggested-heading" className="flex flex-col gap-[var(--space-sm)]">
        <SectionHeading id="suggested-heading" icon={Sparkles}>
          Suggested
        </SectionHeading>
        <div className="flex flex-wrap gap-[var(--space-sm)]">
          {prompts.map(({ text, icon: Icon }) => (
            <button
              key={text}
              type="button"
              onClick={() => submit(text)}
              disabled={chat.streaming || !chat.ready}
              className="inline-flex min-h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill border border-border bg-surface px-[var(--space-sm)] text-body-sm text-content-primary transition-colors hover:border-border-strong hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Icon size={16} strokeWidth={2} className="text-accent-text-on-bg" aria-hidden />
              {text}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
