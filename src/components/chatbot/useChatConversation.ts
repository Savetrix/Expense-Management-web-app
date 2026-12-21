"use client";

import { useEffect, useRef, useState } from "react";

import { authFetch } from "@/lib/authFetch";
import { CONFIRM_MARKER, type PendingCall } from "@/lib/chatbot/confirmMarker";
import { confirmDialog } from "@/lib/dialogManager";
import { startNewConversation } from "@/store/chat/chatSlice";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

import { runChatTurn } from "./chatTurn";

/**
 * The one chat conversation (Redux state.chat), for any view of it: the
 * header panel (ChatPanel) and the Dashboard box (DashboardChatBox) share it.
 */
/** onChanged: called after a turn the person confirmed (a change may have been made), so a screen can reload its numbers. */
export function useChatConversation(companyName?: string, onChanged?: () => void) {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const accessToken: string | undefined = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const messages = useAppSelector((state) => state.chat.messages);
  const status = useAppSelector((state) => state.chat.status);
  const error = useAppSelector((state) => state.chat.error);
  const streaming = status === "streaming";
  // The step the server is on now ("list_invoices"…), for the live status line; null between turns.
  const [step, setStep] = useState<string | null>(null);
  // The message to send again after a failed turn; never a confirmation, which may already have run.
  const [retryText, setRetryText] = useState<string | null>(null);
  const stopRef = useRef<AbortController | null>(null);

  // send() can be re-invoked from confirmPending() well after the render that
  // created it (it awaits a real click on the confirm dialog) — reading
  // `messages`/`status` from that stale closure would build history missing
  // the turn still in flight. These refs always hold the latest values.
  const messagesRef = useRef(messages);
  const streamingRef = useRef(streaming);
  useEffect(() => {
    messagesRef.current = messages;
    streamingRef.current = streaming;
  }, [messages, streaming]);

  // `opts.userConfirmed` is set ONLY by confirmPending, i.e. only when the
  // human actually accepted the dialog. The server treats it as the
  // authorization for a destructive tool (src/lib/chatbot/tools.ts).
  const send = async (text: string, opts: { userConfirmed?: boolean; confirmationToken?: string; confirmedCall?: PendingCall } = {}) => {
    if (!text || streamingRef.current || !accessToken || !qbConnectionId) return;
    streamingRef.current = true;
    setStep(null);
    setRetryText(null);
    const stopper = new AbortController();
    stopRef.current = stopper;
    const history = messagesRef.current.map((m) => ({ role: m.role, content: m.content }));
    const { confirm, failed } = await runChatTurn(dispatch, {
      text,
      history,
      extra: {
        companyName,
        providerName: provider.name,
        ...(opts.userConfirmed ? { userConfirmed: true } : {}),
        ...(opts.confirmationToken ? { confirmationToken: opts.confirmationToken } : {}),
        ...(opts.confirmedCall ? { confirmedCall: opts.confirmedCall } : {}),
      },
      // authFetch refreshes an expired token and re-sends once (safe: the
      // route refuses a token before starting any work).
      post: (body, signal) => authFetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json", "X-QB-Id": qbConnectionId }, body, signal }),
      onStep: setStep,
      signal: stopper.signal,
      confirming: opts.userConfirmed === true,
    });
    if (failed && !opts.userConfirmed) setRetryText(text);
    streamingRef.current = false;
    stopRef.current = null;
    setStep(null);
    if (confirm) void confirmPending(confirm.description, confirm.ticket, confirm.preview, confirm.call);
    else if (opts.userConfirmed) onChanged?.();
  };

  // The model always ends a pending destructive action's explanation with
  // CONFIRM_MARKER (systemPrompt.ts); showing it as a real dialog means a tap
  // the person can trust, not a typed "yes".
  const confirmPending = async (assistantText: string, confirmationToken?: string, preview?: string, confirmedCall?: PendingCall) => {
    // ScanTrix's own "what will change" (preview.ts) when the server sent it;
    // else the model's words. Split/join: the stream sometimes repeats the sentence.
    const description = preview ?? assistantText.split(CONFIRM_MARKER).join("").replace(/\n{3,}/g, "\n\n").trim();
    const confirmed = await confirmDialog({
      title: "Confirm this action",
      message: description || "This action can't be undone.",
      confirmLabel: "Yes, proceed",
      cancelLabel: "Cancel",
      tone: "destructive",
    });
    // Strict === true: this is the human click the server treats as the
    // authorization for a destructive tool. Never widen it to a truthy check.
    if (confirmed === true) void send("Yes, proceed.", { userConfirmed: true, confirmationToken, confirmedCall });
  };

  return {
    messages,
    status,
    error,
    streaming,
    ready: Boolean(accessToken && qbConnectionId),
    providerName: provider.name,
    step,
    send,
    /** Sends the failed message again; null when there is nothing safe to resend. */
    retry: retryText ? () => void send(retryText) : null,
    /** Stops waiting for the reply in progress. */
    stop: () => stopRef.current?.abort(),
    newChat: () => {
      setRetryText(null);
      dispatch(startNewConversation());
    },
  };
}
