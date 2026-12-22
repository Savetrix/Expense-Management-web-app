"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpDown, ChevronRight, Download, FileX2, Mail } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { fetchEmailInvoiceIds } from "@/store/inboundEmail/inboundEmailApi";
import { getInvoices, rejectInvoice } from "@/store/invoice/invoiceApi";
import { setSelectedInvoice } from "@/store/invoice/invoiceSlice";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import {
  INVOICE_STATUS_THEME,
  formatInvoiceDate,
  getInvoiceFailureReason,
  getInvoicePostedDate,
  getInvoiceStatus,
  getInvoiceTitle,
  getUserDisplayName,
} from "@/lib/invoiceDisplay";
import { resolveInvoiceDetailType } from "@/lib/invoiceDetailTheme";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { ErrorState } from "@/components/ui/ErrorState";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonListRows } from "@/components/ui/Skeleton";
import { vendorInitials } from "@/components/invoices/SelectedInvoiceCard";
import { Avatar, DataTable, SearchInput, SelectDropdown, StatusPill } from "@/components/v2/ui";
import { isRejectedInvoice } from "@/lib/outcomeMix";
import { buildListRows, duplicateGroups, failedDuplicateIds, invoiceTimestamp, keepRejects, type ListRow } from "@/lib/invoiceListRows";
import type { DataTableColumn } from "@/components/v2/ui";
import { buildPatternIndex, patternConflict, patternConflictText } from "@/lib/invoiceReviewChecks";
import { OutcomeMixCardV2 } from "@/components/v2/invoices/OutcomeMixCardV2";
import { TopVendorsCardV2 } from "@/components/v2/invoices/TopVendorsCardV2";
import { InvoiceTopRow } from "@/components/v2/invoices/InvoiceTopRow";
import { useNewDashboard } from "@/components/v2/dashboard/useNewDashboard";
import { EmailInvoiceListModal } from "@/components/v2/invoices/EmailInvoiceListModal";
import { Button } from "@/components/ui/Button";
import { invoiceExportRows, toCsv } from "@/lib/invoiceExport";

type ListType = "auto" | "manual" | "failed";
type StatusFilter = "all" | "pending" | ListType;

const STATUS_ORDER: StatusFilter[] = ["all", "pending", "auto", "manual", "failed"];
const TAB_ORDER: ListType[] = ["auto", "manual", "failed"];

const STATUS_META: Record<StatusFilter, { label: string; emptyMessage: string }> = {
  all: { label: "All", emptyMessage: "No invoices yet. Scanned invoices will appear here." },
  pending: { label: "Pending", emptyMessage: "No pending invoices. Invoices awaiting review will appear here." },
  auto: {
    label: "Auto-Posted",
    emptyMessage: "No auto-posted invoices yet. Invoices with high confidence will appear here.",
  },
  manual: {
    label: "Manually Posted",
    emptyMessage: "No manually posted invoices yet. Reviewed invoices will appear here.",
  },
  failed: { label: "Failed", emptyMessage: "No failed invoices. Invoices that couldn't be processed will appear here." },
};

const SORT_OPTIONS: { by: "date" | "amount"; dir: "asc" | "desc"; label: string }[] = [
  { by: "date", dir: "desc", label: "Newest first" },
  { by: "date", dir: "asc", label: "Oldest first" },
  { by: "amount", dir: "desc", label: "Amount: high to low" },
  { by: "amount", dir: "asc", label: "Amount: low to high" },
];

function isListType(value: string | null): value is ListType {
  return value === "auto" || value === "manual" || value === "failed";
}

function isStatusFilter(value: string | null): value is StatusFilter {
  return value === "all" || value === "pending" || isListType(value);
}

// Always two decimals — rounding to whole units hid the cents, so a tile read
// 52 for invoices adding up to 51.95.
function formatAmount(total: number): string {
  return total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function InvoiceListContentV2() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const searchParams = useSearchParams();

  const typeParam = searchParams.get("type");
  const statusFilter: StatusFilter = isStatusFilter(typeParam) ? typeParam : "all";

  const {
    invoices: allInvoices,
    autoPostedInvoices,
    manualPostedInvoices,
    pendingInvoices,
    failedInvoices,
    loading,
    error,
  } = useAppSelector((state) => state.invoice);
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  // 30 Nov: with the per-company switch on, the old Dashboard's top row sits here.
  const newLayout = useNewDashboard();
  const emailInvoiceIds = useAppSelector((state) => state.inboundEmail.emailInvoiceIds);
  // Rejecting needs APPROVE_POST_QBO on the backend: everyone but contributors.
  const connections = useAppSelector((state) => state.quickBooks.connections);
  const activeConnection =
    connections.length === 1 ? connections[0] : connections.find((c) => c._id === qbConnectionId);
  const canReject = activeConnection?.role?.toLowerCase() !== "contributor";

  const [searchText, setSearchText] = useState("");
  const [sortIndex, setSortIndex] = useState(0);
  const [vendorFilter, setVendorFilter] = useState("all");
  const [currencyFilter, setCurrencyFilter] = useState("all");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [showFailedDuplicates, setShowFailedDuplicates] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const sort = SORT_OPTIONS[sortIndex];

  const refetch = () => {
    dispatch(getInvoices());
  };

  useEffect(() => {
    if (!qbConnectionId) return;
    refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qbConnectionId]);

  useEffect(() => {
    dispatch(fetchEmailInvoiceIds());
  }, [dispatch]);

  useEffect(() => {
    setSearchText("");
  }, [statusFilter]);

  const combinedInvoices = useMemo(
    () => [...pendingInvoices, ...autoPostedInvoices, ...manualPostedInvoices, ...failedInvoices],
    [pendingInvoices, autoPostedInvoices, manualPostedInvoices, failedInvoices],
  );

  const emailSourced = useMemo(() => new Set(emailInvoiceIds), [emailInvoiceIds]);
  const patternIndex = useMemo(() => buildPatternIndex(combinedInvoices), [combinedInvoices]);

  const statusFilteredInvoices: InvoiceRecord[] = useMemo(() => {
    if (statusFilter === "all") return combinedInvoices;
    if (statusFilter === "pending") return pendingInvoices;
    if (statusFilter === "auto") return autoPostedInvoices;
    if (statusFilter === "manual") return manualPostedInvoices;
    return failedInvoices;
  }, [statusFilter, combinedInvoices, pendingInvoices, autoPostedInvoices, manualPostedInvoices, failedInvoices]);

  const vendorOptions = useMemo(() => {
    const names = new Set<string>();
    combinedInvoices.forEach((invoice) => {
      const name = invoice.extractedData?.vendorName?.trim();
      if (name) names.add(name);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [combinedInvoices]);

  const currencyOptions = useMemo(() => {
    const currencies = new Set<string>();
    combinedInvoices.forEach((invoice) => {
      const currency = invoice.extractedData?.currency?.trim();
      if (currency) currencies.add(currency);
    });
    return Array.from(currencies).sort();
  }, [combinedInvoices]);

  const filteredInvoices = useMemo(() => {
    let list = statusFilteredInvoices;

    if (vendorFilter !== "all") {
      list = list.filter((invoice) => invoice.extractedData?.vendorName === vendorFilter);
    }
    if (currencyFilter !== "all") {
      list = list.filter((invoice) => invoice.extractedData?.currency === currencyFilter);
    }

    const query = searchText.trim().toLowerCase();
    if (query) {
      list = list.filter((invoice) => {
        const vendor = invoice.extractedData?.vendorName?.toLowerCase() || "";
        const number = invoice.extractedData?.invoiceNumber?.toLowerCase() || "";
        const amount = String(invoice.extractedData?.totalAmount ?? "");
        return vendor.includes(query) || number.includes(query) || amount.includes(query);
      });
    }

    return [...list].sort((a, b) => {
      const aValue = sort.by === "amount" ? a.extractedData?.totalAmount || 0 : invoiceTimestamp(a);
      const bValue = sort.by === "amount" ? b.extractedData?.totalAmount || 0 : invoiceTimestamp(b);
      return sort.dir === "asc" ? aValue - bValue : bValue - aValue;
    });
  }, [statusFilteredInvoices, vendorFilter, currencyFilter, searchText, sort]);

  // Over the whole company list, so a status or vendor filter doesn't un-hide them.
  const hiddenIds = useMemo(
    () => (showFailedDuplicates ? new Set<string>() : failedDuplicateIds(combinedInvoices)),
    [showFailedDuplicates, combinedInvoices],
  );
  const visible = useMemo(() => filteredInvoices.filter((i) => !hiddenIds.has(i._id)), [filteredInvoices, hiddenIds]);
  // Keep works on a copy's whole group, so a filter that hides the posted copy can't let a pending one be kept.
  const fullGroupOf = useMemo(
    () => new Map(duplicateGroups(combinedInvoices).flatMap((group) => group.map((inv) => [inv._id, group] as const))),
    [combinedInvoices],
  );
  const hiddenCount = filteredInvoices.length - visible.length;

  // `visible` is the screen's rows in the screen's order, group members included.
  const exportCsv = () => {
    const blob = new Blob(["\uFEFF" + toCsv(invoiceExportRows(visible))], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `invoices-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    // Revoking synchronously can cancel the download in older Safari/Firefox.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  // Read once: the cutoff is two months back, so a stale-by-minutes clock is fine and render stays pure.
  const [now] = useState(Date.now);
  const rows = useMemo(
    () =>
      buildListRows(visible, {
        now,
        collapseAuto: statusFilter === "all",
        expanded,
        expandAll: searchText.trim() !== "",
      }),
    [visible, now, statusFilter, expanded, searchText],
  );

  const toggleGroup = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const describeCopy = (invoice: InvoiceRecord) =>
    [
      invoice.extractedData?.vendorName || "Unknown vendor",
      `#${invoice.extractedData?.invoiceNumber || "—"}`,
      `${invoice.extractedData?.currency || ""} ${formatAmount(invoice.extractedData?.totalAmount || 0)}`.trim(),
      `uploaded ${formatInvoiceDate(invoice.createdAt)}`,
    ].join(" · ");

  // One at a time: groups are small and a loop stays under the API's rate limit.
  const handleKeepDuplicate = async (kept: InvoiceRecord, cluster: InvoiceRecord[]) => {
    const toReject = keepRejects(kept, cluster);
    if (toReject.length === 0 || keeping) return;
    const confirmed = await confirmDialog({
      title: `Reject ${toReject.length} other cop${toReject.length === 1 ? "y" : "ies"}?`,
      message: `Keeping ${describeCopy(kept)}.\n\nThese will be rejected:\n${toReject.map(describeCopy).join("\n")}\n\nA rejected invoice can't be restored; it has to be uploaded again.`,
      confirmLabel: "Reject",
      tone: "destructive",
      size: "wide",
    });
    if (!confirmed) return;
    setKeeping(true);
    try {
      const reason = `Duplicate of invoice #${kept.extractedData?.invoiceNumber || ""} — kept the copy from ${formatInvoiceDate(kept.createdAt)}`;
      let failures = 0;
      for (const invoice of toReject) {
        const result = await dispatch(rejectInvoice({ invoiceId: invoice._id, reason }));
        if (!rejectInvoice.fulfilled.match(result)) {
          failures += 1;
          const payload = result.payload;
          showToast(
            `${invoice.extractedData?.vendorName || "Invoice"}: ${typeof payload === "string" ? payload : "Could not reject"}`,
            "error",
          );
        }
      }
      const succeeded = toReject.length - failures;
      if (succeeded > 0) showToast(`Rejected ${succeeded} duplicate${succeeded === 1 ? "" : "s"}.`, "success");
    } finally {
      setKeeping(false);
    }
  };

  const handleOpenFullDetails = (invoice: InvoiceRecord) => {
    // The pipeline can finish and auto-post a "processing" invoice at any
    // moment in the background — opening /review right as that happens would
    // land the user on a review screen for an invoice that's already been
    // posted out from under them. Block navigation entirely until it settles
    // into pending/auto/manual/failed, rather than guessing where to send it.
    if (invoice.postedStatus === "processing") {
      showToast("This invoice is still processing — please wait a moment.", "neutral");
      return;
    }
    dispatch(setSelectedInvoice(invoice));
    if (resolveInvoiceDetailType(invoice.postedStatus) === "pending") {
      router.push(`/invoices/${invoice._id}/review`);
      return;
    }
    router.push(`/invoices/${invoice._id}${statusFilter !== "all" ? `?type=${statusFilter}` : ""}`);
  };

  const tabCounts: Record<ListType, number> = {
    auto: autoPostedInvoices.length,
    manual: manualPostedInvoices.length,
    failed: failedInvoices.length,
  };

  const meta = STATUS_META[statusFilter];

  const invoiceColumns: DataTableColumn<InvoiceRecord>[] = [
    {
      key: "vendor",
      header: "Vendor / Invoice",
      width: "38%",
      render: (invoice) => {
        const status = getInvoiceStatus(invoice.postedStatus);
        const failureReason = getInvoiceFailureReason(invoice);
        const invoiceNumber = invoice.extractedData?.invoiceNumber;
        const vendorName =
          invoice.extractedData?.vendorName ||
          invoice.file?.originalName?.replace(/\.pdf$/i, "").replace(/%20/g, " ") ||
          "Unknown Vendor";
        const fromEmail = emailSourced.has(invoice._id);
        const claimTag = (invoice.expenseClaimId || invoice.claimReceipt) && (
          <span className="inline-flex w-fit shrink-0 items-center rounded-pill bg-status-info-bg px-[var(--space-xs)] py-[1px] text-tiny font-bold text-status-info-text">
            Reimbursement
          </span>
        );
        const numberConflict =
          invoiceNumber && invoice.postedStatus !== "failed"
            ? patternConflict(patternIndex, {
                number: invoiceNumber,
                vendorId: invoice.vendor?.vendorDbId,
                vendorName: invoice.extractedData?.vendorName ?? "",
                excludeId: invoice._id,
              })
            : null;
        // Right after the invoice number when there is one; on its own line otherwise.
        const tagInline = !failureReason && !!invoiceNumber;
        return (
          <div className="flex items-center gap-[var(--space-xs)]">
            <Avatar
              name={getInvoiceTitle(invoice)}
              initials={vendorInitials(invoice)}
              shape="square"
              size="sm"
              toneClassName={status === "auto" ? "bg-accent-bg text-status-success-text" : "bg-border text-nav-bg"}
            />
            <div className="min-w-0">
              <p className="truncate text-caption font-bold text-content-primary">{vendorName}</p>
              {failureReason ? (
                <p className="truncate text-tiny text-status-danger-text">{failureReason}</p>
              ) : invoiceNumber ? (
                <div className="flex min-w-0 items-center gap-[var(--space-xs)]">
                  <p className="truncate text-tiny text-content-secondary">#{invoiceNumber}</p>
                  {claimTag}
                </div>
              ) : null}
              {fromEmail && (
                <span className="mt-[2px] inline-flex w-fit items-center gap-[2px] rounded-pill bg-surface-alt px-[var(--space-xs)] py-[1px] text-tiny font-bold text-content-secondary">
                  <Mail size={10} strokeWidth={2.5} />
                  Email
                </span>
              )}
              {!tagInline && claimTag && <div className="mt-[2px]">{claimTag}</div>}
              {numberConflict && invoiceNumber && (
                <span
                  title={patternConflictText(invoiceNumber, numberConflict.numbers, numberConflict.vendorName)}
                  className="mt-[2px] inline-flex w-fit items-center rounded-pill bg-status-warning-bg px-[var(--space-xs)] py-[1px] text-tiny font-bold text-status-warning-text"
                >
                  Check vendor
                </span>
              )}
            </div>
          </div>
        );
      },
    },
    {
      key: "received",
      header: "Received",
      width: "14%",
      render: (invoice) => (
        <span className="block truncate whitespace-nowrap text-content-secondary">{getInvoicePostedDate(invoice)}</span>
      ),
    },
    {
      key: "uploadedBy",
      header: "Posted By",
      width: "17%",
      render: (invoice) => (
        <span className="block truncate text-content-secondary">{getUserDisplayName(invoice.uploadedBy) || "—"}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "17%",
      render: (invoice) => {
        const status = getInvoiceStatus(invoice.postedStatus);
        return (
          <span className="block truncate whitespace-nowrap">
            <StatusPill status={status} rejected={isRejectedInvoice(invoice)} />
          </span>
        );
      },
    },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      width: "12%",
      render: (invoice) => (
        <span className="block truncate whitespace-nowrap font-bold text-content-primary">
          {formatAmount(invoice.extractedData?.totalAmount || 0)}
        </span>
      ),
    },
    {
      key: "chevron",
      header: "",
      align: "right",
      width: "32px",
      render: () => <ChevronRight size={16} strokeWidth={2} className="inline text-content-muted" />,
    },
  ];

  // Group rows fill only the Vendor cell; invoice rows inside an open group are indented there.
  const columns: DataTableColumn<ListRow>[] = invoiceColumns.map((col) => ({
    ...col,
    render: (row) => {
      if (row.kind === "invoice") {
        const cell = col.render(row.invoice);
        if (col.key !== "vendor") return cell;
        const indent = row.depth === 1 ? "pl-4" : row.depth === 2 ? "pl-8" : "";
        const keepGroup = row.cluster && (fullGroupOf.get(row.invoice._id) ?? row.cluster);
        const canKeep = canReject && !!keepGroup && keepRejects(row.invoice, keepGroup).length > 0;
        return (
          // Wraps by the column's own width (not the window's): beside the pill the name got squeezed out.
          <div className={`flex flex-wrap items-center justify-between gap-x-[var(--space-sm)] gap-y-[var(--space-xs)] ${indent}`}>
            <div className="min-w-[min(100%,9rem)] max-w-full flex-1">{cell}</div>
            {row.copies ? (
              // No handler: the click bubbles to the row, which opens or closes the copies.
              <button
                type="button"
                aria-expanded={expanded.has(`d:${row.dupKey}`) || searchText.trim() !== ""}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-[2px] rounded-pill bg-surface-alt px-[var(--space-sm)] text-caption font-bold text-content-primary"
              >
                ×{row.copies} copies
                <ChevronRight size={12} strokeWidth={2.5} />
              </button>
            ) : canKeep && keepGroup ? (
              <button
                type="button"
                disabled={keeping}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleKeepDuplicate(row.invoice, keepGroup);
                }}
                className="min-h-[44px] shrink-0 text-caption font-semibold text-accent-text-on-bg disabled:opacity-50"
              >
                Keep this one
              </button>
            ) : null}
          </div>
        );
      }
      if (col.key !== "vendor") return null;
      return (
        // No handler: Enter/Space click the button and the click bubbles to the row's toggle.
        <button
          type="button"
          aria-expanded={row.open}
          className="flex min-h-[44px] items-center gap-[var(--space-xs)] text-caption font-bold text-content-primary"
        >
          <ChevronRight
            size={16}
            strokeWidth={2}
            className={`shrink-0 text-content-muted transition-transform ${row.open ? "rotate-90" : ""}`}
          />
          {row.label} · {row.count}
        </button>
      );
    },
  }));

  const hiddenFailedLink = hiddenCount > 0 && (
    <button
      type="button"
      onClick={() => setShowFailedDuplicates(true)}
      className="min-h-[44px] w-fit text-caption font-semibold text-content-primary"
    >
      {hiddenCount} failed duplicate{hiddenCount === 1 ? "" : "s"} hidden · <span className="text-accent-text-on-bg underline">Show</span>
    </button>
  );

  return (
    <div className="flex w-full flex-col gap-[var(--space-md)] p-[var(--space-md)] sm:gap-[var(--space-lg)] sm:p-[var(--space-lg)]">
      {newLayout && (
        <InvoiceTopRow
          counts={{
            all: combinedInvoices.length,
            pending: pendingInvoices.length,
            auto: tabCounts.auto,
            manual: tabCounts.manual,
            failed: tabCounts.failed,
            rejected: failedInvoices.filter(isRejectedInvoice).length,
          }}
        />
      )}
      {/* 6-column grid (4/2 split, ~66/33) instead of a centered max-width
          column + fixed 320px sidebar — the fixed sidebar left dead space on
          wide viewports instead of the two sides scaling together. Stacks to
          a single column below lg. */}
      <div className="grid grid-cols-1 gap-[var(--space-md)] sm:gap-[var(--space-lg)] lg:grid-cols-6 lg:items-start">
        <div className="flex min-w-0 flex-col gap-[var(--space-md)] lg:col-span-4">
          {/* Stat tiles — per-status invoice counts, doubling as status
              shortcuts (click to filter), matching the reference design's
              dark "Total" hero tile + 3 status-tinted tiles. */}
          {newLayout === false && (
          <div className="grid grid-cols-2 gap-[var(--space-sm)] sm:grid-cols-4">
            <button
              type="button"
              onClick={() => router.replace("/invoices?type=all")}
              className="flex flex-col justify-between rounded-lg border border-nav-bg bg-nav-bg px-[var(--space-sm)] py-[10px] text-left"
            >
              <p className="text-tiny font-bold uppercase tracking-wider text-nav-muted">Total</p>
              <div className="my-[2px]">
                <p className="text-h3 font-bold tracking-tight text-white">{combinedInvoices.length}</p>
              </div>
              <p className="text-tiny text-nav-muted">invoice{combinedInvoices.length === 1 ? "" : "s"}</p>
            </button>
            {TAB_ORDER.map((t) => {
              const tileTheme = INVOICE_STATUS_THEME[t];
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => router.replace(`/invoices?type=${t}`)}
                  className={`flex flex-col justify-between rounded-lg border px-[var(--space-sm)] py-[10px] text-left ${tileTheme.cardBgClass} ${
                    t === "auto"
                      ? "border-status-success-border"
                      : t === "manual"
                        ? "border-status-warning-border"
                        : "border-status-danger-border"
                  }`}
                >
                  <p className={`text-tiny font-bold uppercase tracking-wider ${tileTheme.accentTextClass}`}>
                    {tileTheme.label}
                  </p>
                  <div className="my-[2px]">
                    <p className={`text-h3 font-bold tracking-tight ${tileTheme.accentTextClass}`}>
                      {tabCounts[t]}
                    </p>
                  </div>
                  <p className={`text-tiny ${tileTheme.accentTextClass}`}>invoice{tabCounts[t] === 1 ? "" : "s"}</p>
                </button>
              );
            })}
          </div>
          )}

          <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
            {/* Filter toolbar */}
            <div className="flex flex-col gap-[var(--space-sm)] border-b border-border bg-page p-[var(--space-md)]">
              <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
                <SearchInput
                  // Own row on phones: Export CSV / Email list squeezed it to a few px.
                  widthClassName="basis-full sm:basis-auto lg:w-72"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="Search vendor, invoice #, amount"
                />
                <SelectDropdown
                  uiSize="sm"
                  icon={<ArrowUpDown size={14} strokeWidth={2.25} />}
                  value={sortIndex}
                  onChange={(event) => setSortIndex(Number(event.target.value))}
                  className="w-[150px] lg:ml-auto"
                >
                  {SORT_OPTIONS.map((option, index) => (
                    <option key={option.label} value={index}>
                      {option.label}
                    </option>
                  ))}
                </SelectDropdown>
                <Button variant="outline" size="sm" onClick={exportCsv} disabled={visible.length === 0}>
                  <Download size={14} strokeWidth={2.25} />
                  Export CSV
                </Button>
                {canReject && (
                  <Button variant="outline" size="sm" onClick={() => setEmailing(true)} disabled={visible.length === 0}>
                    <Mail size={14} strokeWidth={2.25} />
                    Email list
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
                <SelectDropdown
                  uiSize="sm"
                  value={statusFilter}
                  onChange={(event) => router.replace(`/invoices?type=${event.target.value}`)}
                >
                  {STATUS_ORDER.map((s) => (
                    <option key={s} value={s}>
                      Status: {STATUS_META[s].label}
                    </option>
                  ))}
                </SelectDropdown>

                <SelectDropdown uiSize="sm" value={vendorFilter} onChange={(event) => setVendorFilter(event.target.value)}>
                  <option value="all">Vendor: All</option>
                  {vendorOptions.map((vendor) => (
                    <option key={vendor} value={vendor}>
                      {vendor}
                    </option>
                  ))}
                </SelectDropdown>

                <SelectDropdown uiSize="sm" value={currencyFilter} onChange={(event) => setCurrencyFilter(event.target.value)}>
                  <option value="all">Currency: All</option>
                  {currencyOptions.map((currency) => (
                    <option key={currency} value={currency}>
                      {currency}
                    </option>
                  ))}
                </SelectDropdown>
              </div>
              {visible.length > 0 && hiddenFailedLink}
            </div>

            {/* Skeleton only when there's nothing to show yet — a refetch
                over cached invoices (every visit refetches) keeps the table
                mounted instead of blanking it and losing a click in flight.
                Same rule as the dashboard's Recent table. */}
            {loading && allInvoices.length === 0 ? (
              <div className="p-[var(--space-md)]">
                <SkeletonListRows count={4} />
              </div>
            ) : error ? (
              <div className="p-[var(--space-md)]">
                <ErrorState message="Couldn't load these invoices." onRetry={refetch} />
              </div>
            ) : statusFilteredInvoices.length === 0 ? (
              <EmptyState icon={<FileX2 size={28} strokeWidth={1.5} />} title="No invoices found" description={meta.emptyMessage} />
            ) : visible.length === 0 ? (
              <div className="flex flex-col items-center py-[var(--space-xl)] text-center">
                <p className="font-bold text-content-primary">No invoices match these filters</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchText("");
                    setVendorFilter("all");
                    setCurrencyFilter("all");
                  }}
                  className="mt-[var(--space-sm)] text-body-sm font-semibold text-accent"
                >
                  Clear filters
                </button>
                {hiddenFailedLink}
              </div>
            ) : (
              <DataTable
                columns={columns}
                rows={rows}
                getRowKey={(row) =>
                  row.kind === "group" ? `g:${row.key}` : row.cluster ? `m:${row.invoice._id}` : row.invoice._id
                }
                onRowClick={(row) =>
                  row.kind === "group"
                    ? toggleGroup(row.key)
                    : row.dupKey
                      ? toggleGroup(`d:${row.dupKey}`)
                      : handleOpenFullDetails(row.invoice)
                }
                getRowClassName={(row) => (row.kind === "group" ? "bg-page" : "")}
                bordered={false}
                maxHeightClassName="max-h-[560px]"
              />
            )}
          </div>
        </div>

        {emailing && <EmailInvoiceListModal invoiceIds={visible.map((i) => i._id)} onClose={() => setEmailing(false)} />}

        <aside className="flex min-w-0 flex-col gap-[var(--space-md)] lg:sticky lg:top-[var(--space-lg)] lg:col-span-2">
          <OutcomeMixCardV2 invoices={combinedInvoices} />
          <TopVendorsCardV2 invoices={allInvoices} />
        </aside>
      </div>
    </div>
  );
}
