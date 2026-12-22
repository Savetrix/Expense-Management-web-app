"use client";

import Link from "next/link";
import { ReactNode, useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { fetchMonthEndAccounts } from "@/store/monthEnd/monthEndApi";
import type { AccrualStatus, AwaitingInvoiceDto, MonthEndAccountDto, PrepaymentDisplayStatus } from "@/store/monthEnd/monthEndApi";

import { ACCRUAL_STATUS_LABELS, formatMoney, rangeLabel, STATUS_LABELS } from "./format";

// Form pieces and lookups shared by the month-end trackers (ported from the
// ScanTrix-X-Breifcase branch's monthEnd/shared.tsx, wired to real data).

export const FIELD_LABEL_CLASS = "text-body-sm font-semibold text-content-primary";
export const FIELD_INPUT_CLASS =
  "mt-[var(--space-xs)] h-[50px] w-full rounded-md border border-border bg-page px-[var(--space-md)] text-body text-content-primary placeholder:text-content-secondary focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60";
export const NOTE_CLASS = "rounded-md border border-status-info-border bg-status-info-bg p-[var(--space-sm)] text-caption text-status-info-text";
export const ERROR_NOTE_CLASS = "rounded-md border border-error/30 bg-error/10 p-[var(--space-sm)] text-caption font-semibold text-error";
export const SECTION_TITLE_CLASS = "text-tiny font-bold uppercase tracking-wider text-content-muted";

const STATUS_VARIANTS: Record<PrepaymentDisplayStatus, "success" | "warning" | "error" | "neutral"> = {
  review: "warning",
  active: "success",
  completed: "neutral",
  archived: "neutral",
};

export function StatusBadge({ status }: { status: PrepaymentDisplayStatus }) {
  return <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>;
}

const ACCRUAL_VARIANTS: Record<AccrualStatus, "success" | "warning" | "error" | "neutral"> = {
  draft: "warning",
  open: "success",
  reversed: "neutral",
  matched: "success",
  written_off: "neutral",
  archiving: "error",
  archived: "neutral",
};

/** flagged: reversed with no bill after its reversal month. */
export function AccrualStatusBadge({ status, flagged = false }: { status: AccrualStatus; flagged?: boolean }) {
  return flagged ? <Badge variant="error">No bill yet</Badge> : <Badge variant={ACCRUAL_VARIANTS[status]}>{ACCRUAL_STATUS_LABELS[status]}</Badge>;
}

export function Field({ label, children, hint, className = "" }: { label: string; children: ReactNode; hint?: string; className?: string }) {
  return (
    <div className={className}>
      <label className={FIELD_LABEL_CLASS}>{label}</label>
      {children}
      {hint && <p className="mt-[var(--space-xs)] text-caption text-content-secondary">{hint}</p>}
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  disabled,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number" | "date";
  placeholder?: string;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? "0.01" : undefined}
        className={FIELD_INPUT_CLASS}
      />
    </Field>
  );
}

export interface AccountOption {
  value: string;
  label: string;
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  disabled,
  hint,
  placeholder = "Select an account…",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: AccountOption[];
  disabled?: boolean;
  hint?: string;
  placeholder?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled || options.length === 0} className={FIELD_INPUT_CLASS}>
        {options.length === 0 && <option value="">No accounts loaded</option>}
        {options.length > 0 && value === "" && !options.some((o) => o.value === "") && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/**
 * The company's synced accounts with their month-end uses (GET
 * /month-end/accounts — the API's own type rules, so no list of account types
 * lives here). `loaded` stays false while loading and when the read failed
 * (a contributor gets 403). `reload` after creating an account.
 */
export function useMonthEndAccounts(enabled = true) {
  const dispatch = useAppDispatch();
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId) ?? "";
  const [state, setState] = useState<{ forId: string; accounts: MonthEndAccountDto[]; error: string } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void dispatch(fetchMonthEndAccounts()).then((r) => {
      if (cancelled) return;
      if (fetchMonthEndAccounts.fulfilled.match(r)) setState({ forId: qbConnectionId, accounts: r.payload, error: "" });
      else {
        setState({ forId: qbConnectionId, accounts: [], error: r.payload?.message ?? "Couldn't load the accounts." });
        // The API's rate limit window is 5s; a page loading many things at once can trip it.
        if (r.payload?.statusCode === 429 && tick < 2) retry = setTimeout(() => setTick((t) => t + 1), 5000);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [dispatch, qbConnectionId, enabled, tick]);

  const current = state?.forId === qbConnectionId ? state : null;
  return {
    accounts: current?.accounts ?? [],
    loaded: !!current && !current.error,
    error: current?.error ?? "",
    reload: useCallback(() => setTick((t) => t + 1), []),
  };
}

/**
 * Scanned invoices flagged as this kind but not posted yet (feedback
 * 2026-12-19: an upload must show under To review, not only on Invoices).
 * Their schedule is made when the bill is posted — "Review & post" opens the
 * invoice's review screen, where posting it books it and makes the draft.
 */
export function AwaitingPostList({ rows, noun }: { rows: AwaitingInvoiceDto[]; noun: string }) {
  if (!rows.length) return null;
  return (
    <div className="border-b border-border bg-warning/5 p-[var(--space-md)]">
      <p className={SECTION_TITLE_CLASS}>Waiting to be posted ({rows.length})</p>
      <p className="mt-[var(--space-xs)] text-caption text-content-secondary">
        Detected as {noun} on upload. Post the invoice to book it — its schedule then appears below.
      </p>
      <ul className="mt-[var(--space-sm)] flex flex-col gap-[var(--space-xs)]">
        {rows.map((r) => (
          <li key={r.invoiceId} className="flex flex-wrap items-center gap-[var(--space-sm)] rounded-md border border-border bg-surface px-[var(--space-sm)] py-[var(--space-xs)] text-body-sm">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-bold">{r.vendorName ?? "Unknown vendor"}</span>
              <span className="text-content-secondary">
                {" · "}
                {r.invoiceNumber ?? "no number"}
                {r.total != null && ` · ${formatMoney(r.total, r.currency)}`}
                {r.servicePeriodStart && ` · ${rangeLabel(r.servicePeriodStart, r.servicePeriodEnd)}`}
                {r.suggested && " · looks like equipment"}
              </span>
            </span>
            <Link href={`/invoices/${r.invoiceId}/review`} className="shrink-0 text-caption font-bold text-accent hover:underline">
              Review &amp; post
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
