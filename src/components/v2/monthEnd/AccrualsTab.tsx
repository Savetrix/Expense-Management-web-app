"use client";

import Link from "next/link";
import { Plus, Receipt } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { localToday } from "@/components/v2/bankTransactions/listView";
import { DataTable, Tabs } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { useAppDispatch } from "@/store/hooks";
import { matchAccrual, writeOffAccrual } from "@/store/monthEnd/monthEndApi";
import type { AccrualStatus, PrepaymentDto } from "@/store/monthEnd/monthEndApi";

import { ACCRUAL_STATUS_LABELS, accrualActualLabel, accrualAttention, accrualCounts, dateLabel, formatMoney, varianceLabel } from "./format";
import { AccrualStatusBadge, SECTION_TITLE_CLASS } from "./shared";

// Accrued expenses (layout from the ScanTrix-X-Breifcase mock, without its
// suggested accruals, adjustments, reversal batches, reconciliation card,
// export and filters — not built). An accrual is made here, not from an invoice.

interface Props {
  accruals: PrepaymentDto[];
  loading: boolean;
  /** The list couldn't be loaded — never shown as "nothing here". */
  failed?: boolean;
  canPost: boolean;
  onOpen: (accrual: PrepaymentDto) => void;
  /** Opens the create form; `from` = re-accrue (prefilled from that accrual). */
  onNew: (from?: PrepaymentDto) => void;
  onChange: (accrual: PrepaymentDto) => void;
}

const ITEM_CLASS =
  "flex flex-col gap-[var(--space-sm)] rounded-md border border-status-info-border bg-status-info-bg p-[var(--space-sm)] sm:flex-row sm:items-center sm:justify-between";

export function AccrualsTab({ accruals, loading, failed = false, canPost, onOpen, onNew, onChange }: Props) {
  const dispatch = useAppDispatch();
  const [status, setStatus] = useState<AccrualStatus>("draft");
  const [busyId, setBusyId] = useState("");
  const counts = accrualCounts(accruals);
  const rows = accruals.filter((a) => a.accrualStatus === status);
  const attention = accrualAttention(accruals, localToday());
  const hasStrip = attention.flagged.length + attention.suggested.length + attention.drafts.length > 0 || attention.open.count > 0;

  const match = async (a: PrepaymentDto, invoiceId: string) => {
    setBusyId(a._id);
    const r = await dispatch(matchAccrual({ id: a._id, invoiceId }));
    setBusyId("");
    if (matchAccrual.fulfilled.match(r)) {
      onChange(r.payload);
      showToast("Matched — the accrual is settled.", "success");
    } else showToast(r.payload?.message ?? "Couldn't match the invoice.", "error");
  };

  const writeOff = async (a: PrepaymentDto) => {
    const ok = await confirmDialog({
      title: "Write off this accrual?",
      message: `No bill came for “${a.description}”. Nothing is posted: the reversal already took the ${formatMoney(a.estimate ?? 0, a.currency)} back out. You can reopen it later.`,
      confirmLabel: "Write off",
    });
    if (!ok) return;
    setBusyId(a._id);
    const r = await dispatch(writeOffAccrual({ id: a._id, kind: "accrual" }));
    setBusyId("");
    if (writeOffAccrual.fulfilled.match(r)) onChange(r.payload);
    else showToast(r.payload?.message ?? "Couldn't write off the accrual.", "error");
  };

  const columns: DataTableColumn<PrepaymentDto>[] = [
    { key: "vendor", header: "Vendor", width: "160px", render: (a) => <span className="block truncate font-bold">{a.vendorName ?? "—"}</span> },
    { key: "description", header: "Description", width: "200px", render: (a) => <span className="block truncate">{a.description || "—"}</span> },
    { key: "gl", header: "Expense GL", width: "160px", render: (a) => <span className="block truncate text-content-secondary">{a.pnlAccountName ?? a.pnlAccountId ?? "—"}</span> },
    { key: "estimate", header: "Estimate", width: "120px", align: "right", render: (a) => <span className="font-semibold">{formatMoney(a.estimate ?? 0, a.currency)}</span> },
    { key: "actual", header: "Actual", width: "120px", align: "right", render: accrualActualLabel },
    { key: "variance", header: "Variance", width: "120px", align: "right", render: (a) => varianceLabel(a.variance, a.currency) },
    {
      key: "dates",
      header: "Accrued / reverses",
      width: "200px",
      render: (a) => (
        <span className="text-content-secondary">
          {dateLabel(a.accrualDate)} → {dateLabel(a.reversalDate)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "200px",
      render: (a) => (
        <span className="flex flex-wrap items-center gap-1">
          {a.accrualStatus && <AccrualStatusBadge status={a.accrualStatus} flagged={a.flagged} />}
          {a.recurring && <span className="text-caption text-content-secondary">recurring</span>}
          {!a.closedAs && (a.matches?.length ?? 0) > 0 && <span className="text-caption text-content-secondary">partly matched</span>}
          {a.failedCount > 0 && <span className="text-caption font-semibold text-error">{a.failedCount} failed</span>}
          {a.posting && <span className="text-caption text-content-secondary">{a.postingJob === "archive" ? "removing…" : "posting…"}</span>}
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-[var(--space-md)]">
      {hasStrip && !loading && (
        <div className="flex flex-col gap-[var(--space-sm)] rounded-lg border border-border bg-surface p-[var(--space-md)] shadow-sm">
          <p className={SECTION_TITLE_CLASS}>Needs attention</p>
          {attention.flagged.map((a) => (
            <div key={`f-${a._id}`} className={ITEM_CLASS}>
              <p className="text-body-sm text-status-info-text">
                <span className="font-semibold">{a.description}</span> ({a.vendorName}, {formatMoney(a.estimate ?? 0, a.currency)}): reversed on{" "}
                {dateLabel(a.reversalDate)}, {a.matches?.length ? "only partly matched" : "no bill yet"}.
              </p>
              <div className="flex shrink-0 flex-wrap gap-[var(--space-sm)]">
                <Button variant="outline" size="sm" onClick={() => onOpen(a)}>
                  Open
                </Button>
                {canPost && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => onNew(a)}>
                      Re-accrue
                    </Button>
                    <Button size="sm" onClick={() => writeOff(a)} loading={busyId === a._id} disabled={!!busyId}>
                      Write off
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
          {attention.suggested.map(({ accrual: a, candidate: c }) => (
            <div key={`s-${a._id}`} className={ITEM_CLASS}>
              <p className="text-body-sm text-status-info-text">
                <Link href={`/invoices/${c.invoiceId}`} className="font-semibold hover:underline">
                  {c.invoiceNumber || "A bill"}
                </Link>{" "}
                from {a.vendorName}, {formatMoney(c.amount, a.currency)} on {dateLabel(c.invoiceDate)}, may settle &ldquo;{a.description}&rdquo; (
                {formatMoney(a.estimate ?? 0, a.currency)}).
              </p>
              <div className="flex shrink-0 flex-wrap gap-[var(--space-sm)]">
                <Button variant="outline" size="sm" onClick={() => onOpen(a)}>
                  Open
                </Button>
                {canPost && (
                  <Button size="sm" onClick={() => match(a, c.invoiceId)} loading={busyId === a._id} disabled={!!busyId}>
                    Match
                  </Button>
                )}
              </div>
            </div>
          ))}
          {attention.drafts.map((a) => (
            <div key={`d-${a._id}`} className={ITEM_CLASS}>
              <p className="text-body-sm text-status-info-text">
                Post the {dateLabel(a.accrualDate)} accrual <span className="font-semibold">{a.description}</span> ({a.vendorName},{" "}
                {formatMoney(a.estimate ?? 0, a.currency)}){a.recurringParentId ? " — next month's recurring draft" : ""}.
              </p>
              <Button size="sm" className="shrink-0" onClick={() => onOpen(a)}>
                Review
              </Button>
            </div>
          ))}
          {attention.open.count > 0 && (
            <p className="text-caption text-content-secondary">
              {attention.open.count} open accrual{attention.open.count === 1 ? "" : "s"} at {dateLabel(attention.open.monthEnd)} totalling{" "}
              {formatMoney(attention.open.total)}.
            </p>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] border-b border-border bg-page p-[var(--space-md)]">
          <div className="max-w-full overflow-x-auto">
            <Tabs
              items={(Object.keys(ACCRUAL_STATUS_LABELS) as AccrualStatus[]).map((s) => ({ value: s, label: ACCRUAL_STATUS_LABELS[s], count: counts[s] }))}
              value={status}
              onChange={(v) => setStatus(v as AccrualStatus)}
            />
          </div>
          {canPost && (
            <Button size="sm" onClick={() => onNew()}>
              <Plus size={16} strokeWidth={2.25} />
              New accrual
            </Button>
          )}
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          getRowKey={(a) => a._id}
          onRowClick={onOpen}
          bordered={false}
          maxHeightClassName="max-h-[560px]"
          emptyState={
            loading ? (
              <p className="p-[var(--space-lg)] text-center text-body-sm text-content-secondary">Loading accruals…</p>
            ) : failed ? (
              <p className="p-[var(--space-lg)] text-center text-body-sm text-content-secondary">Couldn&apos;t load accruals — try again above.</p>
            ) : (
              <EmptyState
                icon={<Receipt size={28} strokeWidth={1.75} />}
                title={`No ${ACCRUAL_STATUS_LABELS[status].toLowerCase()} accruals`}
                description="Accrue an expense whose bill hasn't arrived by month-end: the accrual and its reversal post together, and the real bill is matched when it comes."
              />
            )
          }
        />
      </div>
    </div>
  );
}
