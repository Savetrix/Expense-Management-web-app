"use client";

import { formatAmount } from "./format";
import type { AccountCard } from "./accountFilter";

/**
 * The bank accounts side by side, as at the top of QuickBooks' bank page
 * (Saurabh, 28 Dec): the only place to choose which account the page shows.
 */
export function AccountCards({ cards, value, onChange }: { cards: AccountCard[]; /** A card's key; "" = all accounts. */ value: string; onChange: (key: string) => void }) {
  const all = cards.reduce((n, c) => n + c.toReview, 0);
  const items = [
    { key: "", name: "All accounts", detail: `${cards.length} account${cards.length === 1 ? "" : "s"}`, balance: null as string | null, toReview: all },
    ...cards.map((c) => ({
      key: c.key,
      name: c.name,
      detail: [c.mask ? `••${c.mask}` : null, c.currency].filter(Boolean).join(" · ") || "Currency not known",
      balance: c.balance === null ? null : formatAmount(c.balance),
      toReview: c.toReview,
    })),
  ];
  return (
    // Wide enough for one and a half cards on a phone, so it is clear the row scrolls sideways.
    <div role="group" aria-label="Bank account" className="flex snap-x scroll-px-[var(--space-md)] gap-[var(--space-sm)] overflow-x-auto border-b border-border bg-page p-[var(--space-md)]">
      {items.map((c) => {
        const on = c.key === value;
        return (
          <button
            key={c.key || "all"}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(c.key)}
            title={c.name}
            className={`flex w-56 shrink-0 snap-start flex-col gap-[var(--space-sm)] rounded-md border bg-surface p-[var(--space-md)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
              on ? "border-primary ring-1 ring-primary" : "border-border hover:bg-surface-alt"
            }`}
          >
            <span className="block w-full">
              <span className="block truncate text-body-sm font-semibold text-content-primary">{c.name}</span>
              <span className="block truncate text-caption text-content-primary">{c.detail}</span>
            </span>
            <span className="flex w-full items-baseline justify-between gap-[var(--space-sm)] text-caption text-content-primary">
              <span className="whitespace-nowrap">
                <span className="font-semibold">{c.toReview}</span> to review
              </span>
              {c.balance !== null && (
                <span className="truncate" title="Balance at the bank">
                  <span className="sr-only">Bank balance </span>
                  {c.balance}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
