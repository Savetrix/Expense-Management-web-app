// Shared between systemPrompt.ts (instructs the model to emit this exact
// sentence when it wants the user to confirm a destructive action) and
// ChatPanel.tsx (detects the sentence in a completed assistant message to
// trigger the app's real confirmDialog() instead of relying on the user
// noticing it and typing "yes" back). Plain string, safe in both the server
// and client bundles.
export const CONFIRM_MARKER = "Reply yes to confirm, or no to cancel.";

// Out-of-band channel for the consent ticket, server -> client. Deliberately
// NOT part of any tool schema and never shown to the model: the ticket is the
// thing that proves "the user was shown exactly this operation", so letting
// the model hold it would let it mint and spend its own consent. U+001F (unit
// separator) cannot occur in model prose, so the client can strip the line
// unambiguously before rendering.
export const CONSENT_FRAME_PREFIX = "\u001fSAVETRIX_CONSENT:";
export const CONSENT_FRAME_SUFFIX = "\u001f";

const CONSENT_FRAME_RE = new RegExp(`${CONSENT_FRAME_PREFIX}([^${CONSENT_FRAME_SUFFIX}]*)${CONSENT_FRAME_SUFFIX}`);

// 17 Dec: the server's own "what will change" text travels in the same frame,
// after a U+001D, as base64url, so the Confirm dialog shows ScanTrix's words
// rather than the model's.
const PREVIEW_SEPARATOR = "\u001d";
// 21 Dec: the exact pending call (tool + arguments) follows after a U+001C. The
// chat history is text only, so on "Yes" the model no longer knows the ids it
// used; the client sends this back and the route hands it to the model. The
// ticket still has to match, so an edited call is refused, never widened.
const CALL_SEPARATOR = "\u001c";

export interface PendingCall {
  name: string;
  args: Record<string, unknown>;
}

const base64url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (encoded: string): string | undefined => {
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes) || undefined;
  } catch {
    return undefined;
  }
};

/** The frame the chat route appends: the ticket, the preview and the pending call when there are ones. */
export function consentFrame(ticket: string, preview?: string, call?: PendingCall): string {
  const encoded = preview ? `${PREVIEW_SEPARATOR}${base64url(preview.slice(0, 4000))}` : "";
  const callPart = call ? `${CALL_SEPARATOR}${base64url(JSON.stringify(call))}` : "";
  return `${CONSENT_FRAME_PREFIX}${ticket}${encoded}${callPart}${CONSENT_FRAME_SUFFIX}`;
}

const framePart = (text: string) => CONSENT_FRAME_RE.exec(text)?.[1]?.split(CALL_SEPARATOR);

/** The consent ticket from a reply, if the server attached one. */
export function extractConsentTicket(text: string): string | undefined {
  return framePart(text)?.[0]?.split(PREVIEW_SEPARATOR)[0] || undefined;
}

/** ScanTrix's "what will change" text from a reply, if the server attached one. */
export function extractConsentPreview(text: string): string | undefined {
  const encoded = framePart(text)?.[0]?.split(PREVIEW_SEPARATOR)[1];
  return encoded ? fromBase64url(encoded) : undefined;
}

/** The exact pending call from a reply, if the server attached one. */
export function extractConsentCall(text: string): PendingCall | undefined {
  const encoded = framePart(text)?.[1];
  const json = encoded ? fromBase64url(encoded) : undefined;
  if (!json) return undefined;
  try {
    return parsePendingCall(JSON.parse(json));
  } catch {
    return undefined;
  }
}

/** A pending call as sent back by the client: untrusted, so only its shape is kept. */
export function parsePendingCall(value: unknown): PendingCall | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { name, args } = value as { name?: unknown; args?: unknown };
  if (typeof name !== "string" || !/^[a-z_]{1,64}$/.test(name)) return undefined;
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  return { name, args: args as Record<string, unknown> };
}

/**
 * The reply as the user should see it: no consent frame, complete or partial.
 *
 * Cuts at the first U+001F rather than at the full prefix. A frame still
 * arriving may have sent only "\u001fSAVET" so far, which doesn't match the
 * prefix; U+001F never occurs in prose, so everything from it on is control
 * data. Must be applied to the WHOLE reply so far, not to each chunk: a frame
 * split across chunks leaves its second half without any marker at all.
 */
export function stripConsentFrame(text: string): string {
  return text.replace(CONSENT_FRAME_RE, "").split(CONSENT_FRAME_SUFFIX)[0];
}

// Live steps, server -> client (30 Nov): when the chat starts a tool, the
// server sends "\u001eSAVETRIX_STEP:<tool name>\u001e" straight away, so the
// app can say what is happening ("Checking your invoices") instead of a bare
// spinner. U+001E (record separator) never occurs in prose and differs from
// the consent frame's U+001F, so stripConsentFrame keeps working unchanged.
export const STEP_FRAME_PREFIX = "\u001eSAVETRIX_STEP:";
export const STEP_FRAME_SUFFIX = "\u001e";
const STEP_FRAME_RE = /\u001eSAVETRIX_STEP:([a-z_]*)\u001e/g;

/**
 * The reply without step frames, and the latest step named. A frame still
 * arriving (no closing U+001E yet) is held back too. Like stripConsentFrame,
 * apply it to the WHOLE reply so far, never to one chunk.
 */
export function splitStepFrames(text: string): { text: string; step: string | null } {
  let step: string | null = null;
  let out = text.replace(STEP_FRAME_RE, (_match, tool: string) => {
    step = tool;
    return "";
  });
  const open = out.indexOf(STEP_FRAME_SUFFIX);
  if (open >= 0) out = out.slice(0, open);
  return { text: out, step };
}
