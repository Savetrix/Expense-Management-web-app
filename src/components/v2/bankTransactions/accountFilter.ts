// The account cards on top of the bank page (Saurabh, 28 Dec): one per bank
// account plus "All accounts", and which card a line belongs to. Pure, so it is
// tested without a screen (src/test/bankAccountFilter.test.ts).
import type { LedgerAccountDto, NamedAccountDto } from "@/store/bankFeeds/bankFeedsApi";

import { lineCurrency } from "./glList";
import { tabOf } from "./listView";
import type { BankAccount, BankTransaction } from "./types";

export interface AccountCard {
  /** What the choice is saved as: "id:<account>" for a connected bank account, "name:<label>" for any other. */
  key: string;
  name: string;
  mask: string | null;
  currency: string | null;
  /** Lines left in To review, whatever their date. */
  toReview: number;
  /** The bank's own balance; null when there is none (an imported file has none). */
  balance: number | null;
}

/** As lib/bankFeeds/sync.ts accountLabel: a file imported into a connected account carries this name. */
const labelOf = (a: BankAccount) => `${a.institutionName} ${a.name}${a.mask ? ` ••${a.mask}` : ""}`.trim().toLowerCase();

/** The card a line belongs to. */
export function accountKeyOf(bankAccounts: readonly BankAccount[]): (t: Pick<BankTransaction, "accountId" | "accountName">) => string {
  const ids = new Set(bankAccounts.map((a) => a.id));
  const byLabel = new Map(bankAccounts.map((a) => [labelOf(a), a.id]));
  return (t) => {
    const label = (t.accountName ?? "").trim().toLowerCase();
    const id = t.accountId && ids.has(t.accountId) ? t.accountId : byLabel.get(label);
    return id ? `id:${id}` : `name:${label}`;
  };
}

/** Connected accounts first, then accounts that only have lines (an imported file, a bank disconnected since). */
export function accountCards(args: {
  bankAccounts: readonly BankAccount[];
  named: readonly NamedAccountDto[];
  chart: readonly LedgerAccountDto[];
  homeCurrency: string | null | undefined;
  txns: readonly BankTransaction[];
}): AccountCard[] {
  const { bankAccounts, txns } = args;
  const keyOf = accountKeyOf(bankAccounts);
  const cards = new Map<string, AccountCard>(
    bankAccounts.map((a) => [
      `id:${a.id}`,
      { key: `id:${a.id}`, name: `${a.institutionName} ${a.name}`.trim(), mask: a.mask ?? null, currency: lineCurrency({ accountId: a.id, accountName: "" }, args), toReview: 0, balance: a.currentBalance ?? null },
    ]),
  );
  const others: AccountCard[] = [];
  for (const t of txns) {
    const key = keyOf(t);
    let card = cards.get(key);
    if (!card) {
      card = { key, name: t.accountName?.trim() || "No account name", mask: null, currency: lineCurrency(t, args), toReview: 0, balance: null };
      cards.set(key, card);
      others.push(card);
    }
    if (tabOf(t) === "review") card.toReview += 1;
  }
  others.sort((a, b) => a.name.localeCompare(b.name));
  return [...bankAccounts.map((a) => cards.get(`id:${a.id}`) as AccountCard), ...others];
}

// ------------------------------------------------- the last choice, per company

const savedKey = (qbConnectionId: string) => `bank.account.${qbConnectionId}`;

export function readSavedAccount(qbConnectionId: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(savedKey(qbConnectionId)) ?? "";
  } catch {
    return ""; // storage switched off in the browser: the choice lasts for the visit
  }
}

export function saveAccount(qbConnectionId: string, key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(savedKey(qbConnectionId), key);
  } catch {
    // as above
  }
}
