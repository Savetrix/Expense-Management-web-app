// Accepts a team invite right after sign-in: the ?inviteToken from the URL
// wins, else the one InviteAcceptContent stored. Pure (no browser APIs) so
// the hook in store/quickBooks supplies storage and the accept call.

export const INVITE_ACCEPT_FALLBACK = "We couldn't accept your invite automatically. Please ask for a new invite link.";

export type InviteAcceptOutcome = { attempted: boolean; ok: boolean; message?: string };

export async function acceptInviteAfterSignIn({
  urlToken,
  readStoredToken,
  clearStoredToken,
  accept,
}: {
  urlToken?: string | null;
  readStoredToken: () => Promise<string | null | undefined>;
  clearStoredToken: () => Promise<unknown>;
  accept: (token: string) => Promise<{ ok: boolean; message?: string }>;
}): Promise<InviteAcceptOutcome> {
  const stored = (await readStoredToken()) || null;
  const token = urlToken?.trim() || stored;
  if (stored) await clearStoredToken();
  if (!token) return { attempted: false, ok: true };
  const r = await accept(token);
  return r.ok ? { attempted: true, ok: true } : { attempted: true, ok: false, message: r.message || INVITE_ACCEPT_FALLBACK };
}
