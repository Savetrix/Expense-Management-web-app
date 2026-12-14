"use client";

import { ArrowRight, Clock } from "lucide-react";
import Link from "next/link";
import { useCallback } from "react";

import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoices } from "@/store/invoice/invoiceApi";

import { AccountingSyncCard } from "./AccountingSyncCard";
import { InvoiceDropzoneV2 } from "./InvoiceDropzone";
import { useInvoiceUpload, useProcessingPoll } from "./useInvoiceUpload";

/** The same numbers the table's Status filter shows for each status (InvoiceListContentV2). */
export interface InvoiceCounts {
  all: number;
  pending: number;
  auto: number;
  manual: number;
  /** Failed, rejected ones included — the "Failed" filter shows both. */
  failed: number;
  rejected: number;
}

/**
 * The Dashboard's old top row, on the Invoices screen (30 Nov, switch
 * "newDashboard"): upload, the status counts, pending review and the
 * accounting software sync card. Same components and handlers as the old
 * Dashboard; the counts come from the table's own filters so they always match.
 */
export function InvoiceTopRow({ counts }: { counts: InvoiceCounts }) {
  const dispatch = useAppDispatch();
  const connected = useAppSelector((state) => state.quickBooks.connected);
  const lastFetchedAt = useAppSelector((state) => state.invoice.lastFetchedAt);
  const syncInvoices = useCallback(() => dispatch(getInvoices()), [dispatch]);
  const upload = useInvoiceUpload(syncInvoices);
  useProcessingPoll();

  const rows: { label: string; count: number; href: string; dot: string }[] = [
    { label: "All invoices", count: counts.all, href: "/invoices?type=all", dot: "bg-content-primary" },
    { label: "Auto-posted", count: counts.auto, href: "/invoices?type=auto", dot: "bg-status-success-text" },
    { label: "Manually posted", count: counts.manual, href: "/invoices?type=manual", dot: "bg-status-info-text" },
    { label: counts.rejected > 0 ? `Failed (incl. ${counts.rejected} rejected)` : "Failed", count: counts.failed, href: "/invoices?type=failed", dot: "bg-status-danger-text" },
  ];

  return (
    <div className="grid grid-cols-1 gap-[var(--space-md)] sm:gap-[var(--space-lg)] lg:grid-cols-6">
      <div className="flex min-w-0 flex-col gap-[var(--space-md)] md:flex-row lg:col-span-4">
        <InvoiceDropzoneV2 compact uploading={upload.uploading} progressLabel={upload.progressLabel} onFilesSelected={upload.uploadFiles} />
        <nav aria-label="Invoices by status" className="flex flex-col justify-center rounded-lg border border-border bg-surface px-[var(--space-lg)] py-[var(--space-sm)] shadow-sm md:w-64">
          {rows.map((row, i) => (
            <Link
              key={row.href}
              href={row.href}
              className={`flex min-h-11 items-center justify-between gap-[var(--space-sm)] rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${i < rows.length - 1 ? "border-b border-border" : ""}`}
            >
              <span className="flex min-w-0 items-center gap-[var(--space-sm)] text-body-sm text-content-primary/70">
                <span className={`h-2 w-2 shrink-0 rounded-full ${row.dot}`} aria-hidden />
                <span className="truncate">{row.label}</span>
              </span>
              <span className="text-h2 font-semibold tabular-nums text-content-primary">{row.count}</span>
            </Link>
          ))}
        </nav>
      </div>

      <div className="flex min-w-0 flex-col gap-[var(--space-md)] lg:col-span-2">
        {/* The same highlighted card as main's Dashboard (round 2: Saurabh noticed it had turned plain). */}
        <Link
          href="/invoices?type=pending"
          className="flex items-center gap-[var(--space-sm)] rounded-lg bg-nav-bg p-[var(--space-md)] text-white shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
        >
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-accent">
            <Clock size={22} strokeWidth={2} className="text-accent-ink" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-caption font-bold uppercase tracking-wide text-nav-text">Pending Review</span>
            <span className="mt-[var(--space-xs)] block text-body-sm font-medium text-white">
              {counts.pending === 1 ? "1 invoice needs your review" : `${counts.pending} invoices need your review`}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-[var(--space-sm)]">
            <span className="flex h-7 min-w-7 items-center justify-center rounded-pill bg-nav-hover px-[var(--space-xs)] text-body-sm font-bold text-white">{counts.pending}</span>
            <ArrowRight size={18} strokeWidth={2} className="shrink-0 text-white" aria-hidden />
          </span>
        </Link>
        {connected && <AccountingSyncCard lastSyncedAt={lastFetchedAt} syncInvoices={syncInvoices} />}
      </div>
    </div>
  );
}
