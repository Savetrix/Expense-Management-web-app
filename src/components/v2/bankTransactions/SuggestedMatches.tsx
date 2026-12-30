"use client";

import { AlertTriangle, Paperclip, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { DataTable } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import { taxCodeLabel } from "@/lib/quickbooks/taxCode";

import type { Lookups } from "./coding";
import { formatAmount } from "./format";
import { matchTitle, type StrongSuggestion } from "./matching";

/**
 * Column widths shared with the lines table below (TransactionsTab), so a
 * suggested match lines up with the same Date / Description / Amount / Vendor /
 * GL account / Tax columns. Both tables start with DataTable's tick box column.
 */
export const LINE_COLUMN_WIDTH = {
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
  /** True when Match also records the payment in QuickBooks/Xero. */
  sends: boolean;
  /** One row's own button, or the ticked rows / all of them from the button on top. */
  onMatch: (picked: StrongSuggestion[]) => void;
  onDismiss: (txnId: string) => void;
  /** Opens the line's details: a line shown here isn't in the list below. */
  onOpen: (txnId: string) => void;
  /** "Bill not in QuickBooks yet": Match may post the ScanTrix bill first (off when the feature is switched off). */
  postsBills: boolean;
  /** Why a ScanTrix bill can't be posted yet, or null when it can. */
  billWaiting?: (invoiceId: string) => string | null;
  /** Lines being matched now: their buttons are off, so a second click does nothing. */
  busyIds: ReadonlySet<string>;
  /** Why a line couldn't be matched, by line id. */
  errors: ReadonlyMap<string, string>;
}

/**
 * Box above the "To review" list: bank lines whose best bill or customer
 * invoice matches on amount, date and name. Each one shows the same details as
 * a line below, so the person sees where the money goes.
 */
export function SuggestedMatches({ suggestions, lookups, providerName, sends, onMatch, onDismiss, onOpen, postsBills, billWaiting, busyIds, errors }: SuggestedMatchesProps) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  if (suggestions.length === 0) return null;
  /** The bill isn't in QuickBooks/Xero yet and ScanTrix posts it first. */
  const postsFirst = (s: StrongSuggestion) => sends && !s.invoice.billId && postsBills;
  const waiting = (s: StrongSuggestion) => (postsFirst(s) ? (billWaiting?.(s.invoice.id) ?? null) : null);
  const canMatch = (s: StrongSuggestion) => !waiting(s) && !busyIds.has(s.txn.id);
  const matchable = suggestions.filter(canMatch);
  // A ticked row that has gone (matched, or hidden by the filters) no longer counts.
  const picked = matchable.filter((s) => ticked.has(s.txn.id));
  const working = suggestions.some((s) => busyIds.has(s.txn.id));

  const columns: DataTableColumn<StrongSuggestion>[] = [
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
          <button type="button" onClick={() => onOpen(s.txn.id)} className="block w-full min-w-0 text-left" title="Open details">
            <span className="block truncate font-semibold text-content-primary hover:underline">{s.txn.description || "—"}</span>
            <span className="block truncate text-content-secondary">{s.txn.accountName || "—"}</span>
          </button>
          {errors.has(s.txn.id) && (
            <span role="alert" className="flex items-start gap-0.5 font-semibold text-status-danger-text">
              <AlertTriangle size={12} strokeWidth={2.25} className="mt-0.5 shrink-0" />
              <span className="whitespace-normal break-words">Not matched: {errors.get(s.txn.id)}</span>
            </span>
          )}
        </>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: LINE_COLUMN_WIDTH.amount,
      align: "right",
      render: (s) => (
        <span className={`font-semibold ${s.txn.amount < 0 ? "text-status-danger-text" : "text-status-success-text"}`}>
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
            ? `Customer invoice${s.invoice.number ? ` #${s.invoice.number}` : ""} · ${s.invoice.date}`
            : `Bill${s.invoice.number ? ` #${s.invoice.number}` : ""} · ${s.invoice.date}`;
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
                title={`The bill has to be in ${providerName} before this line can be matched to it there.`}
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
      render: (s) => (
        <span className="inline-flex items-center gap-[var(--space-sm)]">
          {waiting(s) ? (
            <Link
              href={`/invoices/${s.invoice.id}`}
              className="text-caption font-semibold text-accent hover:underline"
              title={waiting(s) ?? undefined}
            >
              Bill waiting in ScanTrix
            </Link>
          ) : (
            <button
              type="button"
              className={ROW_PRIMARY}
              disabled={busyIds.has(s.txn.id)}
              onClick={() => onMatch([s])}
              title={
                postsFirst(s)
                  ? `Posts this bill to ${providerName}, then matches this bank line to it`
                  : matchTitle(s.invoice, providerName, sends && Boolean(s.invoice.billId))
              }
            >
              {busyIds.has(s.txn.id) && <Spinner size="sm" />}
              {postsFirst(s) ? "Post bill & match" : "Match"}
            </button>
          )}
          <button type="button" className={ROW_BTN} disabled={busyIds.has(s.txn.id)} onClick={() => onDismiss(s.txn.id)}>
            Not this
          </button>
        </span>
      ),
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
            Suggested matches ({suggestions.length})
          </h3>
          <p className="text-caption text-content-secondary">
            Same amount, within 7 days, same name.{" "}
            {sends
              ? `Match records the payment on that bill or invoice in ${providerName} straight away.`
              : `Match links the line to the bill or invoice; send it to ${providerName} from Matched.`}
          </p>
        </div>
        {matchable.length > 0 && (
          <Button size="sm" disabled={working} onClick={() => onMatch(picked.length > 0 ? picked : matchable)}>
            {picked.length > 0 ? `Match ${picked.length} selected` : `Match all ${matchable.length}`}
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
        selectedKeys={new Set(picked.map((s) => s.txn.id))}
        isRowSelectable={canMatch}
        onToggleRow={(s) =>
          setTicked((prev) => {
            const next = new Set(prev);
            if (!next.delete(s.txn.id)) next.add(s.txn.id);
            return next;
          })
        }
        onToggleAll={(checked) => setTicked(new Set(checked ? matchable.map((s) => s.txn.id) : []))}
      />
    </section>
  );
}
