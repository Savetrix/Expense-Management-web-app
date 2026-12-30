/** "ready" = the user pressed Post; it goes to QuickBooks/Xero once posting is switched on. */
export type BankTxnStatus = "review" | "ready" | "matched" | "excluded" | "transfer";

export interface BankTransaction {
  id: string;
  /** ISO date, YYYY-MM-DD. */
  date: string;
  description: string;
  accountName: string;
  /** Negative = money out, positive = money in. */
  amount: number;
  status: BankTxnStatus;
  source: "csv" | "plaid";
  matchedInvoiceId?: string;
  /** Label of the other account when the line is a transfer between my own accounts. */
  transferAccount?: string;
  /** Local GL account id chosen in "Categorise". */
  categoryId?: string;
  payee?: string;
  /** Server row version, for conflict checks. Absent before the first save. */
  version?: number;
  accountId?: string | null;
  transferAccountId?: string;
  /** Lines a person said "Not this" to as a suggested transfer pair. */
  notTransferWith?: string[];
  taxCodeId?: string;
  vendorId?: string;
  /** Money in: the customer who paid (#56). */
  customerId?: string;
  /** Plaid's cleaned-up merchant name, when it knows one. */
  merchantName?: string;
  /** Plaid's spending category, e.g. TRANSPORTATION_TAXIS_AND_RIDE_SHARES. */
  bankCategory?: string;
  currency?: string | null;
  suggestion?: unknown;
  postingStatus?: "processing" | "posted" | "failed";
  /** The entry in QuickBooks/Xero once sent, or the last error. `found`: someone entered it there directly. */
  posting?: { kind: string; externalId: string | null; url: string | null; error: string | null; postedAt: string | null; viaTransactionId: string | null; found?: LedgerFoundEntry & { auto: boolean } };
  /** Entries already in QuickBooks/Xero that could be this line; a person picks. */
  ledgerCandidates?: LedgerFoundEntry[];
  /** Sent with a Post of an AI-filled line (lineCoding.ts aiFillReport); never stored on the line. */
  aiFill?: Partial<Record<"gl" | "vendor" | "tax", string>>;
  /** Receipts uploaded for the line (paperwork requests). */
  attachments?: { id: string; name: string; mimeType: string; size: number; uploadedAt: string }[];
}

/** An entry already in QuickBooks/Xero (an expense, deposit, transfer or payment). */
export interface LedgerFoundEntry {
  key: string;
  /** "Expense", "Deposit", "Transfer", "Bill payment"... */
  label: string;
  name: string | null;
  date: string;
  amount: number;
  url: string | null;
}

export interface BankAccount {
  id: string;
  /** The bank login (Plaid item) this account belongs to. */
  itemId?: string;
  institutionName: string;
  name: string;
  mask?: string;
  subtype?: string;
  lastSyncedAt: string | null;
  status: "connected" | "needs_relogin" | "syncing";
  /** GL account the bank account posts to in the accounting software. */
  mappedGlAccountId?: string;
  mappedGlAccountName?: string;
  /** Why the bank needs a new sign-in, in plain words. */
  statusDetail?: string | null;
  currentBalance?: number | null;
  currency?: string | null;
  /** Plaid is still pulling the history on the first connect. */
  historyLoading?: boolean;
}

export type DateFormat = "YYYY-MM-DD" | "MM/DD/YYYY" | "DD/MM/YYYY";
export type OutflowMode = "negative" | "debit" | "positive";

export interface ColumnMapping {
  /** Column indexes; -1 = not mapped. */
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
}

export interface ParsedRow {
  /** 1-based line number in the file (header = line 1). */
  line: number;
  date: string;
  description: string;
  amount: number;
}

export interface SkippedRow {
  line: number;
  reason: string;
}

export interface InvoiceCandidate {
  id: string;
  /** "bill" (paid by money out, the default) or a customer "invoice" (paid by money in, #55, 21 Dec). */
  kind?: "bill" | "invoice";
  /** The bill's vendor, or the invoice's customer. */
  vendor: string;
  number: string;
  date: string;
  /** What a bank line can pay. For a customer invoice: what is left of it (matching.ts invoicesLeft). */
  total: number | null;
  /** Customer invoices: the whole invoice, to show "2,000.00 left of 4,520.00" (30 Dec). */
  fullTotal?: number | null;
  /** The bill's id in QuickBooks/Xero once posted; null before. */
  billId?: string | null;
  /** The bill's own GL account and tax code, to show where a match goes. */
  glAccountId?: string | null;
  taxCodeId?: string | null;
  /** Customer invoices: who owes it, and its currency (a payment is in the bank account's currency, 23 Dec). */
  customerId?: string;
  currency?: string | null;
}

/** Whether the customer list has loaded: the Vendor / Customer box says so when it hasn't (23 Dec). */
export type CustomersStatus = { state: "loading" | "ready"; message?: undefined } | { state: "failed"; message: string };
