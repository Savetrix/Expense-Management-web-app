// Bank text as shown to people. Some banks (Wise through Plaid) send an empty
// reference in brackets: "Petro-Canada ()" (Saurabh, 21 Dec, #10). The stored
// text stays as the bank sent it (duplicate checks and learned payees use it);
// only what is shown is tidied.

/** "Petro-Canada ()" → "Petro-Canada"; "A ( ) B" → "A B"; "X (ref)" stays. */
export const tidyBankText = (text: string | null | undefined): string =>
  (text ?? "").replace(/\s*\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
