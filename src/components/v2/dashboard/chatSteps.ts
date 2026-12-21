// What the chat box says while ScanTrix works (30 Nov). Each tool the server
// starts (STEP frames, src/lib/chatbot/confirmMarker.ts) has a plain label, so
// the person sees what is really happening, not a bare spinner.
export const STEP_LABEL: Record<string, string> = {
  list_invoices: "Looking through your invoices",
  get_invoice_detail: "Opening the invoice",
  summarize_spend: "Adding up your spend",
  list_vendors: "Checking your vendors",
  list_gl_accounts: "Checking your GL accounts",
  list_tax_codes: "Checking your tax codes",
  get_pending_summary: "Counting what's waiting for you",
  update_invoice: "Preparing the change",
  post_invoice_to_qb: "Getting the invoice ready to post",
  reject_invoice: "Preparing the rejection",
  create_vendor: "Setting up the vendor",
  update_vendor: "Preparing the vendor change",
  deactivate_vendor: "Preparing the vendor change",
  reactivate_vendor: "Reactivating the vendor",
  create_gl_account: "Setting up the GL account",
  sync_accounts: "Syncing your accounts",
  sync_tax_codes: "Syncing your tax codes",
  invite_team_member: "Preparing the invite",
  get_my_profile: "Checking your profile",
  list_team_members: "Checking your team",
  list_bank_lines: "Looking through your bank lines",
  post_bank_line: "Getting the bank line ready to post",
  exclude_bank_line: "Preparing the change",
  list_reimbursements_to_approve: "Checking reimbursements waiting for you",
  approve_reimbursement: "Preparing the approval",
  reject_reimbursement: "Preparing the rejection",
  list_prepayments: "Checking your prepayment schedules",
  publish_prepayment: "Preparing the schedule",
  remove_team_member: "Preparing the change",
  get_bank_line: "Opening the bank line",
  list_bank_accounts: "Checking your bank accounts",
  code_bank_line: "Preparing the change",
  restore_bank_line: "Preparing the change",
  match_bank_line_to_bill: "Getting the match ready",
  mark_bank_line_transfer: "Getting the transfer ready",
  not_a_transfer: "Preparing the change",
  link_bank_line_to_ledger_entry: "Preparing the link",
  request_receipt: "Preparing the request",
  attach_receipt: "Finding where to upload",
  sync_bank_account: "Syncing your bank",
  import_bank_statement: "Reading the statement",
};

/** Before any step: what the model is doing, in order. */
export const OPENING = ["Reading your question", "Thinking", "Writing your answer"];

const OPENING_STEP_MS = 2200;
const AFTER_STEP_MS = 2500;
const SLOW_MS = 15000;

/** The status line for a turn in progress. Pure, so it can be tested. */
export function thinkingLabel(args: { step: string | null; sinceStartMs: number; sinceStepMs: number | null }): string {
  if (args.sinceStartMs > SLOW_MS) return "Still working, this one takes a little longer";
  if (args.step) {
    return args.sinceStepMs !== null && args.sinceStepMs > AFTER_STEP_MS ? "Writing your answer" : (STEP_LABEL[args.step] ?? "Working on it");
  }
  return OPENING[Math.min(Math.floor(args.sinceStartMs / OPENING_STEP_MS), OPENING.length - 1)];
}
