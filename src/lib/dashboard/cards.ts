// The "Needs your attention" card shapes, shared by the server (pending.ts)
// and the Dashboard (AttentionCards). No server imports here.
export type PendingKey = "invoices" | "bank" | "reimbursements" | "monthEnd";

export interface PendingCard {
  key: PendingKey;
  /** null when the count couldn't be read (see error). */
  count: number | null;
  error: string | null;
  /** Opens the feature already showing the pending items. */
  href: string;
}

/** Waiting work first (in feature order), then cards that couldn't load, then "All clear". */
export function orderCards(cards: PendingCard[]): PendingCard[] {
  const rank = (c: PendingCard) => (c.count === null ? 1 : c.count > 0 ? 0 : 2);
  return [...cards].sort((a, b) => rank(a) - rank(b));
}
