"use client";

import { Archive, CheckCircle2, Inbox, Monitor } from "lucide-react";
import { ReactNode, useState } from "react";

import { EmptyState } from "@/components/ui/EmptyState";
import { DataTable, Tabs } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import type { AwaitingInvoiceDto, PrepaymentDisplayStatus, PrepaymentDto } from "@/store/monthEnd/monthEndApi";

import { dateLabel, formatMoney, STATUS_LABELS } from "./format";
import { AwaitingPostList, StatusBadge } from "./shared";

// The fixed asset register (layout from the ScanTrix-X-Breifcase mock, without
// its Add asset / Dispose / reconciliation / export / filters — not built).

const EMPTY: Record<PrepaymentDisplayStatus, { icon: ReactNode; title: string; description: string }> = {
  review: {
    icon: <Inbox size={28} strokeWidth={1.75} />,
    title: "No assets to review",
    description: "When an invoice coded to a fixed-asset account is posted, the asset lands here for you to set its useful life and publish.",
  },
  active: {
    icon: <Monitor size={28} strokeWidth={1.75} />,
    title: "No active assets",
    description: "Published assets show here until they're fully depreciated.",
  },
  completed: {
    icon: <CheckCircle2 size={28} strokeWidth={1.75} />,
    title: "Nothing completed yet",
    description: "Assets move here once their last month has been depreciated.",
  },
  archived: {
    icon: <Archive size={28} strokeWidth={1.75} />,
    title: "No archived assets",
    description: "Archived assets are kept here and can be restored to To review.",
  },
};

interface Props {
  assets: PrepaymentDto[];
  loading: boolean;
  /** The list couldn't be loaded — never shown as "nothing here". */
  failed?: boolean;
  /** Scanned invoices of this kind not posted yet (shown under To review). */
  awaiting?: AwaitingInvoiceDto[];
  onOpen: (asset: PrepaymentDto) => void;
}

export function FixedAssetsTab({ assets, loading, failed = false, awaiting = [], onOpen }: Props) {
  const [status, setStatus] = useState<PrepaymentDisplayStatus>("review");
  const counts: Record<PrepaymentDisplayStatus, number> = { review: 0, active: 0, completed: 0, archived: 0 };
  assets.forEach((a) => (counts[a.displayStatus] += 1));
  counts.review += awaiting.length;
  const rows = assets.filter((a) => a.displayStatus === status);

  const columns: DataTableColumn<PrepaymentDto>[] = [
    { key: "name", header: "Asset", width: "200px", render: (a) => <span className="block truncate font-bold">{a.assetName || "—"}</span> },
    { key: "vendor", header: "Vendor", width: "160px", render: (a) => <span className="block truncate text-content-secondary">{a.vendorName ?? "—"}</span> },
    { key: "inService", header: "In service", width: "120px", render: (a) => dateLabel(a.startDate) },
    { key: "cost", header: "Cost", width: "120px", align: "right", render: (a) => <span className="font-semibold">{formatMoney(a.cost ?? 0, a.currency)}</span> },
    { key: "accumulated", header: "Depreciated to date", width: "150px", align: "right", render: (a) => formatMoney(a.accumulatedDepreciation ?? 0, a.currency) },
    { key: "nbv", header: "Net book value", width: "140px", align: "right", render: (a) => formatMoney(a.netBookValue ?? 0, a.currency) },
    {
      key: "status",
      header: "Status",
      width: "150px",
      render: (a) => (
        <span className="flex items-center gap-1">
          <StatusBadge status={a.displayStatus} />
          {a.status === "review" && a.usefulLifeMonths == null && <span className="text-caption text-content-secondary">needs life</span>}
          {a.failedCount > 0 && <span className="text-caption font-semibold text-error">{a.failedCount} failed</span>}
          {a.posting && <span className="text-caption text-content-secondary">{a.postingJob === "archive" ? "removing…" : "posting…"}</span>}
        </span>
      ),
    },
  ];

  const empty = EMPTY[status];
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
      <div className="max-w-full overflow-x-auto border-b border-border bg-page p-[var(--space-md)]">
        <Tabs
          items={(Object.keys(STATUS_LABELS) as PrepaymentDisplayStatus[]).map((s) => ({ value: s, label: STATUS_LABELS[s], count: counts[s] }))}
          value={status}
          onChange={(v) => setStatus(v as PrepaymentDisplayStatus)}
        />
      </div>
      {status === "review" && <AwaitingPostList rows={awaiting} noun="a fixed asset" />}
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(a) => a._id}
        onRowClick={onOpen}
        bordered={false}
        maxHeightClassName="max-h-[560px]"
        emptyState={
          loading ? (
            <p className="p-[var(--space-lg)] text-center text-body-sm text-content-secondary">Loading fixed assets…</p>
          ) : failed ? (
            <p className="p-[var(--space-lg)] text-center text-body-sm text-content-secondary">Couldn&apos;t load fixed assets — try again above.</p>
          ) : (
            <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
          )
        }
      />
    </div>
  );
}
