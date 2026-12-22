// One chat turn, shared by the header chat panel and the Dashboard chat box
// (30 Nov): send the message to /api/chat, stream the reply into the Redux
// conversation, save the conversation, and say whether the reply asks the
// person to confirm an action. No React here, so a test can run a whole turn.
// Moved from ChatPanel.sendText; the behaviour is unchanged.
import { CONFIRM_MARKER, extractConsentCall, extractConsentPreview, extractConsentTicket, splitStepFrames, stripConsentFrame, type PendingCall } from "@/lib/chatbot/confirmMarker";
import { saveCurrentConversation } from "@/store/chat/chatApi";
import { appendAssistantChunk, sendMessage, startAssistantMessage, streamCompleted, streamFailed } from "@/store/chat/chatSlice";

let nextMessageId = 0;
export const newMessageId = () => `chat-${Date.now()}-${++nextMessageId}`;

export interface ChatTurnInput {
  text: string;
  history: { role: "user" | "assistant"; content: string }[];
  /** companyName, providerName, and userConfirmed/confirmationToken after a confirmed action. */
  extra: Record<string, unknown>;
  /** Sends the JSON body to /api/chat (authFetch in the app, a stub in tests). */
  post: (body: string, signal?: AbortSignal) => Promise<Response>;
  /** Called with each step the server starts ("list_invoices"…), for a live status line. */
  onStep?: (tool: string) => void;
  /** Aborting it stops waiting for the reply (the "Stop" button). */
  signal?: AbortSignal;
  /** True when this turn confirms an action ("Yes, proceed."): a lost answer may mean it already ran. */
  confirming?: boolean;
}

/** The browser's own wording ("Failed to fetch", "Load failed") never reaches the person. */
export const OFFLINE_MESSAGE = "ScanTrix couldn't reach the server. Check your connection, then try again.";
export const CONFIRM_LOST_MESSAGE =
  "ScanTrix lost the connection while doing that, so it may or may not have gone through. Check the record before you ask again.";

export interface ChatTurnResult {
  /** Set when the reply asks the person to confirm an action. */
  confirm: { description: string; ticket?: string; preview?: string; call?: PendingCall } | null;
  /** The turn ended in an error (not a Stop). */
  failed?: boolean;
}

type Dispatch = (action: unknown) => unknown;

export async function runChatTurn(dispatch: Dispatch, input: ChatTurnInput): Promise<ChatTurnResult> {
  dispatch(sendMessage({ id: newMessageId(), role: "user", content: input.text }));
  const assistantId = newMessageId();
  dispatch(startAssistantMessage({ id: assistantId }));

  let assistantText = "";
  try {
    const res = await input.post(JSON.stringify({ message: input.text, history: input.history, ...input.extra }), input.signal);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error || "Something went wrong. Please try again.");
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error("Streaming isn't supported in this browser.");
    const decoder = new TextDecoder();
    let shownText = "";
    let lastStep: string | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const delta = decoder.decode(value, { stream: true });
      if (delta) {
        assistantText += delta;
        // The consent frame is a control message, not content. Work out the
        // visible text from the WHOLE reply so far and append only what's
        // new: stripping each chunk separately leaked a frame split across
        // two chunks (its second half carries no marker), showing the
        // ticket and saving it into history.
        const { text: withoutSteps, step } = splitStepFrames(assistantText);
        if (step && step !== lastStep) {
          lastStep = step;
          input.onStep?.(step);
        }
        const visible = stripConsentFrame(withoutSteps);
        if (visible.length > shownText.length) {
          dispatch(appendAssistantChunk({ id: assistantId, delta: visible.slice(shownText.length) }));
          shownText = visible;
        }
      }
    }
    dispatch(streamCompleted());
    return assistantText.includes(CONFIRM_MARKER)
      ? { confirm: { description: stripConsentFrame(splitStepFrames(assistantText).text), ticket: extractConsentTicket(assistantText), preview: extractConsentPreview(assistantText), call: extractConsentCall(assistantText) } }
      : { confirm: null };
  } catch (err) {
    if (input.signal?.aborted) {
      // The person pressed Stop: end the turn quietly, not as an error.
      if (!assistantText) dispatch(appendAssistantChunk({ id: assistantId, delta: "Stopped." }));
      dispatch(streamCompleted());
      return { confirm: null };
    }
    // A TypeError here is the network: no answer came back at all.
    const offline = err instanceof TypeError;
    const message = offline ? (input.confirming ? CONFIRM_LOST_MESSAGE : OFFLINE_MESSAGE) : err instanceof Error ? err.message : "Something went wrong. Please try again.";
    dispatch(streamFailed(message));
    return { confirm: null, failed: true };
  } finally {
    // Persist once per completed turn — NOT per streamed token — and on the
    // failure path too, so a question whose answer errored is still in the
    // history. Not awaited: saving must never block the answer on screen.
    dispatch(saveCurrentConversation());
  }
}
