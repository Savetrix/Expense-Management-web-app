import Link from "next/link";

// Moved from DashboardContentV2 (30 Nov): the Dashboard and the Invoices top row both use it.
// Plain colored-number row (no tinted background) — matches the reference
// design's stats card. Same status color tokens the app uses everywhere
// else (status-success/warning/danger), just applied to the number only.
export function StatRowV2({
  count,
  label,
  href,
  colorClass,
  last,
}: {
  count: number;
  label: string;
  href: string;
  colorClass: string;
  last?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`flex items-center justify-between gap-[var(--space-sm)] py-[var(--space-sm)] ${
        last ? "" : "border-b border-border"
      }`}
    >
      <span className="text-body-sm font-medium text-text-secondary">
        {label}
      </span>
      <span className={`text-h2 font-bold ${colorClass}`}>{count}</span>
    </Link>
  );
}
