"use client";

import { AlertTriangle, Paperclip, Sparkles } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/Button";
import { DataTable } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import { taxCodeLabel } from "@/lib/quickbooks/taxCode";

import type { Lookups } from "./coding";
import { formatAmount } from "./format";
import { payWords, type StrongSuggestion } from "./matching";

/**
 * Column widths shared with the lines table below (TransactionsTab), so a
 * suggested match lines up with the same Date / Description / Amount / Vendor /
 * GL account / Tax columns. "select" is the lines table's checkbox column.
 */
export const LINE_COLUMN_WIDTH = {
  select: "2.5rem",
  date: "96px",
  description: "22%",
  amount: "104px",
  vendor: "15%",
  gl: "17%",
  tax: "12%",
  paperwork: "56px",
  actions: "236px",
} as const;
// The px columns alone need ~530px: below this width the % columns (description, vendor, GL, tax) shrank to nothing on a phone.
export const LINE_TABLE_MIN_WIDTH = "min-w-[1100px]";
// Row buttons (23 Dec): one 36px height and the design system's 8px corner for every action in a line, so Post, Match
// and the icons line up; the ::before strip makes each tap area 44px tall without making the rows taller.
const ROW_BASE =
  "relative inline-flex h-9 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border px-[var(--space-sm)] text-caption font-semibold before:absolute before:inset-x-0 before:-inset-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed";
export const ROW_BTN = `${ROW_BASE} border-border bg-surface text-content-primary hover:bg-surface-alt disabled:opacity-50`;
export const ROW_ICON_BTN = `${ROW_BTN} w-9 px-0`;
/** The line's main action. Off, it turns grey rather than a faded teal that still looks clickable. */
export const ROW_PRIMARY = `${ROW_BASE} border-transparent bg-primary text-accent-ink hover:opacity-90 disabled:border-border disabled:bg-surface-alt disabled:text-content-secondary disabled:hover:opacity-100`;

interface SuggestedMatchesProps {
  suggestions: StrongSuggestion[];
  lookups: Lookups;
  providerName: string;
  /** True when Accept also sends the payment to QuickBooks/Xero. */
  sends: boolean;
  onAccept: (s: StrongSuggestion) => void;
  onDismiss: (txnId: string) => void;
  onAcceptAll: () => void;
  /** "Bill not in QuickBooks yet": post the ScanTrix bill, then pay it with the line (absent when switched off). */
  onPostBillAndPay?: (s: StrongSuggestion) => void;
  billWaiting?: (invoiceId: string) => string | null;
}

/**
 * Box above the "To review" list: bank lines whose best bill matches on amount,
 * date and vendor. Each one shows the same details as a line below — the bill's
 * vendor, GL account and tax code — so the person sees where the money goes.
 */
export function SuggestedMatches({
  suggestions,
  lookups,
  providerName,
  sends,
  onAccept,
  onDismiss,
  onAcceptAll,
  onPostBillAndPay,
  billWaiting,
}: SuggestedMatchesProps) {
  if (suggestions.length === 0) return null;
  const n = suggestions.length;
  // Only what can really be paid now: a bill not in QuickBooks/Xero yet is posted from its own row (23 Dec).
  const payable = sends ? suggestions.filter((s) => s.invoice.billId).length : n;

  const columns: DataTableColumn<StrongSuggestion>[] = [
    {
      key: "select",
      header: "",
      width: LINE_COLUMN_WIDTH.select,
      render: () => (
        <Sparkles
          size={14}
          strokeWidth={2.25}
          className="text-accent"
          aria-hidden
        />
      ),
    },
    {
      key: "date",
      header: "Date",
      width: LINE_COLUMN_WIDTH.date,
      render: (s) => <span className="whitespace-nowrap">{s.txn.date}</span>,
    },
    {
      key: "description",
      header: "Description",
      width: LINE_COLUMN_WIDTH.description,
      render: (s) => (
        <>
          <span className="block truncate font-semibold text-content-primary">
            {s.txn.description || "—"}
          </span>
          <span className="block truncate text-content-secondary">
            {s.txn.accountName || "—"}
          </span>
        </>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: LINE_COLUMN_WIDTH.amount,
      align: "right",
      render: (s) => (
        <span className="font-semibold text-status-danger-text">
          {formatAmount(s.txn.amount)}
        </span>
      ),
    },
    {
      key: "vendor",
      header: "Vendor / Customer",
      width: LINE_COLUMN_WIDTH.vendor,
      render: (s) => <span className="block truncate">{s.invoice.vendor}</span>,
    },
    {
      key: "gl",
      header: "GL account / Match",
      width: LINE_COLUMN_WIDTH.gl,
      render: (s) => {
        const gl = s.invoice.glAccountId
          ? lookups.glById.get(s.invoice.glAccountId)?.name
          : undefined;
        // Customer payments read differently from bill payments (#56, 21 Dec).
        const bill =
          s.invoice.kind === "invoice"
            ? `Customer payment · invoice${s.invoice.number ? ` #${s.invoice.number}` : ""} · ${s.invoice.date}`
            : `Pays bill${s.invoice.number ? ` #${s.invoice.number}` : ""} · ${s.invoice.date}`;
        return (
          <>
            <span className="block truncate">{gl || "—"}</span>
            {s.invoice.billId ? (
              <span
                className="block truncate text-content-secondary"
                title={bill}
              >
                {bill}
              </span>
            ) : (
              <span
                className="flex items-center gap-0.5 truncate font-semibold text-status-warning-text"
                title={`Post the bill to ${providerName} first; until then this payment can't be sent.`}
              >
                <AlertTriangle
                  size={12}
                  strokeWidth={2.25}
                  className="shrink-0"
                />
                Bill not in {providerName} yet
              </span>
            )}
          </>
        );
      },
    },
    {
      key: "tax",
      header: "Tax",
      width: LINE_COLUMN_WIDTH.tax,
      render: (s) => {
        const tax = s.invoice.taxCodeId
          ? lookups.taxById.get(s.invoice.taxCodeId)
          : undefined;
        return (
          <span className="block truncate">
            {tax ? taxCodeLabel(tax) : "—"}
          </span>
        );
      },
    },
    {
      key: "paperwork",
      header: (
        <Paperclip
          size={13}
          strokeWidth={2.25}
          aria-label="Invoice or receipt"
        />
      ),
      width: LINE_COLUMN_WIDTH.paperwork,
      render: (s) =>
        // A customer invoice lives only in the accounting software, not in ScanTrix.
        s.invoice.kind === "invoice" ? null : (
          <Link
            href={`/invoices/${s.invoice.id}`}
            title={`${s.invoice.vendor}${s.invoice.number ? ` #${s.invoice.number}` : ""} in ScanTrix`}
            className="inline-flex text-accent hover:opacity-80"
          >
            <Paperclip size={16} strokeWidth={2.25} />
          </Link>
        ),
    },
    {
      key: "actions",
      header: "",
      width: LINE_COLUMN_WIDTH.actions,
      align: "right",
      render: (s) => {
        const sendsThis = sends && Boolean(s.invoice.billId);
        return (
          <span className="inline-flex items-center gap-[var(--space-sm)]">
            {sends &&
            !s.invoice.billId &&
            onPostBillAndPay &&
            billWaiting?.(s.invoice.id) ? (
              <Link
                href={`/invoices/${s.invoice.id}`}
                className="text-caption font-semibold text-accent hover:underline"
                title={billWaiting(s.invoice.id) ?? undefined}
              >
                Bill waiting in ScanTrix
              </Link>
            ) : sends && !s.invoice.billId && onPostBillAndPay ? (
              <button
                type="button"
                className={ROW_PRIMARY}
                onClick={() => onPostBillAndPay(s)}
                title={`Post this bill to ${providerName}, then pay it with this bank line`}
              >
                Post bill &amp; pay
              </button>
            ) : (
              <button
                type="button"
                className={ROW_PRIMARY}
                onClick={() => onAccept(s)}
                title={payWords(s.invoice, providerName, sendsThis).title}
              >
                {payWords(s.invoice, providerName, sendsThis).label}
              </button>
            )}
            <button
              type="button"
              className={ROW_BTN}
              onClick={() => onDismiss(s.txn.id)}
            >
              Not this
            </button>
          </span>
        );
      },
    },
  ];

  return (
    <section
      className="border-b border-border bg-surface-alt"
      aria-label="Suggested matches"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)]">
        <div>
          <h3 className="flex items-center gap-[var(--space-xs)] text-body-sm font-bold text-content-primary">
            <Sparkles size={16} strokeWidth={2.25} />
            Suggested matches ({n})
          </h3>
          <p className="text-caption text-content-secondary">
            Same amount, within 7 days, same vendor.{" "}
            {sends
              ? `Pay bill records the payment against that bill in ${providerName} straight away.`
              : `Match links the line to the bill; send it to ${providerName} from Matched.`}
          </p>
        </div>
        {payable > 0 && (
          <Button size="sm" onClick={onAcceptAll}>
            {sends ? `Pay all ${payable} bill${payable === 1 ? "" : "s"}` : `Match all ${n}`}
          </Button>
        )}
      </div>
      <DataTable
        columns={columns}
        rows={suggestions}
        getRowKey={(s) => s.txn.id}
        bordered={false}
        // No inner scroll: "Suggested matches (8)" showed five rows (23 Dec). The count is the rows.
        minWidthClassName={LINE_TABLE_MIN_WIDTH}
      />
    </section>
  );
}
