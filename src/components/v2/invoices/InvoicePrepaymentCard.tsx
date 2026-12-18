"use client";

import Link from "next/link";
import { ArrowRight, CalendarRange, Monitor } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { accountOptionsFor } from "@/components/v2/monthEnd/format";
import { SelectField, StatusBadge, useMonthEndAccounts } from "@/components/v2/monthEnd/shared";
import { Modal } from "@/components/v2/ui";
import { showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoiceDetails, updateInvoiceExtractedData } from "@/store/invoice/invoiceApi";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { fetchPrepayments } from "@/store/monthEnd/monthEndApi";
import type { PrepaymentDto, ScheduleKind } from "@/store/monthEnd/monthEndApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

import { prepaymentError, servicePeriodDays } from "./PrepaymentFields";

// On a posted invoice: its month-end schedule of either kind — prepayment or
// fixed asset (with a link to Month-End) — or "Mark as prepayment" / "Create
// asset" for one the scanner didn't flag: that moves its bill to the prepaid
// (or a fixed-asset) account and leaves a draft schedule to publish.
// Bookkeeping roles only; the month-end API refuses contributors.
const POSTING_ROLES = new Set(["owner", "admin", "accountant"]);

const INPUT_CLASS =
  "mt-[var(--space-xs)] h-10 w-full rounded-md border border-border bg-page px-[var(--space-sm)] text-body-sm text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40";

/**
 * recreate: the bill is already on prepaid (a fixed-asset account) and only
 * its schedule is missing. kind "fixed_asset": pick the fixed-asset account
 * instead of a service period.
 */
function MarkAsPrepaymentModal({
  invoice,
  kind = "prepayment",
  recreate = false,
  onClose,
  onDone,
}: {
  invoice: InvoiceRecord;
  kind?: ScheduleKind;
  recreate?: boolean;
  onClose: () => void;
  onDone: () => Promise<boolean>;
}) {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const fa = kind === "fixed_asset";
  const [start, setStart] = useState(invoice.extractedData?.servicePeriodStart ?? "");
  const [end, setEnd] = useState(invoice.extractedData?.servicePeriodEnd ?? "");
  const { accounts } = useMonthEndAccounts(fa);
  const faAccounts = accountOptionsFor(accounts, "fa_cost");
  const [picked, setPicked] = useState("");
  // The invoice's own GL when it's already a fixed-asset account.
  const assetAccountId = picked || faAccounts.find((a) => a.value === invoice.extractedData?.glAccountId)?.value || "";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const days = servicePeriodDays(start, end);
  const noun = fa ? "a fixed asset" : "a prepayment";

  const submit = async () => {
    const problem = fa ? (assetAccountId ? "" : "Choose the fixed-asset account.") : prepaymentError(true, start, end);
    if (problem) return setError(problem);
    setSaving(true);
    setError("");
    const result = await dispatch(
      updateInvoiceExtractedData({
        invoiceId: invoice._id,
        // Both flags, always as booleans: the API then follows them rather than its GL rule.
        extractedData: fa
          ? { isFixedAsset: true, isPrepayment: false, glAccountId: assetAccountId }
          : { isPrepayment: true, isFixedAsset: false, servicePeriodStart: start, servicePeriodEnd: end },
      }),
    );
    setSaving(false);
    if (updateInvoiceExtractedData.fulfilled.match(result)) {
      // The bill moved; the draft is made best-effort, so check it's there.
      if (await onDone()) showToast(`Marked as ${noun} — review its schedule on Month-End.`, "success");
      else
        showToast(
          `The bill moved to the ${fa ? "fixed-asset" : "prepaid"} account, but its schedule couldn't be made — use Create schedule to try again.`,
          "warning",
        );
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      setError(typeof payload === "string" ? payload : payload?.message || `Couldn't mark it as ${noun}.`);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={recreate ? (fa ? "Create depreciation schedule" : "Create prepayment schedule") : fa ? "Create asset" : "Mark as prepayment"}
      widthClassName="max-w-lg"
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={submit} loading={saving}>
            {recreate ? "Create schedule" : fa ? "Create asset" : "Mark as prepayment"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-[var(--space-md)]">
        <p className="text-body-sm text-content-secondary">
          {fa
            ? `The bill in ${provider.name} moves to the fixed-asset account, and a draft depreciation schedule is made for you to set its useful life and publish on Month-End.`
            : `The bill in ${provider.name} moves to the prepaid account, and a schedule that releases it to this invoice's GL account month by month is made for you to review and publish.`}
        </p>
        {fa ? (
          <SelectField label="Fixed-asset account" value={assetAccountId} onChange={setPicked} options={faAccounts} />
        ) : (
          <div className="grid grid-cols-1 gap-[var(--space-sm)] sm:grid-cols-2">
            <label className="text-caption font-semibold text-content-secondary">
              Service start
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={INPUT_CLASS} />
            </label>
            <label className="text-caption font-semibold text-content-secondary">
              Service end
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={INPUT_CLASS} />
            </label>
          </div>
        )}
        {!fa && days != null && <p className="text-caption text-content-secondary">Covers {days} days.</p>}
        {error && <p className="text-caption font-semibold text-error">{error}</p>}
      </div>
    </Modal>
  );
}

export function InvoicePrepaymentCard({ invoice }: { invoice: InvoiceRecord }) {
  const dispatch = useAppDispatch();
  const connections = useAppSelector((state) => state.quickBooks.connections);
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const active = connections.length === 1 ? connections[0] : connections.find((c) => c._id === qbConnectionId);
  const canPost = POSTING_ROLES.has(active?.role ?? "");
  const posted = invoice.postedStatus === "auto" || invoice.postedStatus === "manual";
  const eligible = canPost && posted && !invoice.claimReceipt && !invoice.expenseClaimId;

  const isPrepayment = invoice.extractedData?.isPrepayment === true;
  const isFixedAsset = invoice.extractedData?.isFixedAsset === true;
  // The live schedule's kind (GET /invoices/:id summary), else what the invoice is flagged as.
  const kind: ScheduleKind = invoice.prepaymentSchedule?.kind ?? (isFixedAsset ? "fixed_asset" : "prepayment");
  const fa = kind === "fixed_asset";

  // null = loading; "error" = the read failed (never shown as "no schedule").
  const [schedules, setSchedules] = useState<PrepaymentDto[] | "error" | null>(null);
  const [marking, setMarking] = useState<ScheduleKind | null>(null);

  /** → whether the invoice now has a live schedule (of `k`, by default the one it's shown as). */
  const load = useCallback(async (k: ScheduleKind = kind) => {
    const result = await dispatch(fetchPrepayments({ invoiceId: invoice._id, kind: k }));
    if (!fetchPrepayments.fulfilled.match(result)) {
      setSchedules("error");
      return false;
    }
    setSchedules(result.payload);
    return result.payload.some((s) => s.status !== "archived");
  }, [dispatch, invoice._id, kind]);

  useEffect(() => {
    if (eligible) void load();
  }, [eligible, load]);

  if (!eligible || schedules === null) return null;
  const list = schedules === "error" ? [] : schedules;
  const live = list.find((s) => s.status !== "archived");
  const archived = list.find((s) => s.status === "archived");
  const flagged = fa ? isFixedAsset : isPrepayment;
  const link = (id: string) => `/month-end?${fa ? "asset" : "prepayment"}=${id}`;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
      <div className="flex items-center gap-[var(--space-sm)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-sm)]">
        {fa ? <Monitor size={16} strokeWidth={2} className="text-content-muted" /> : <CalendarRange size={16} strokeWidth={2} className="text-content-muted" />}
        <span className="text-caption font-bold uppercase tracking-wide text-content-secondary">{fa ? "Fixed asset" : "Prepayment"}</span>
        {live && <StatusBadge status={live.displayStatus} />}
      </div>
      <div className="flex flex-col gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)] text-body-sm">
        {schedules === "error" ? (
          <p className="text-content-secondary">
            Couldn&apos;t check its {fa ? "depreciation" : "prepayment"} schedule.{" "}
            <button type="button" onClick={() => void load()} className="font-bold text-accent hover:underline">
              Try again
            </button>
          </p>
        ) : live ? (
          <>
            {fa ? (
              <p className="text-content-secondary">
                Posted to {live.costAccountName ?? "the fixed-asset account"} and depreciated to {live.pnlAccountName ?? "depreciation expense"}
                {live.usefulLifeMonths ? ` over ${live.usefulLifeMonths} months.` : "."}
                {live.status === "review" && (live.usefulLifeMonths ? " Publish the schedule to post its journals." : " Set its useful life and publish the schedule.")}
              </p>
            ) : (
              <p className="text-content-secondary">
                Posted to {live.balanceAccountName ?? "the prepaid account"} and released to {live.pnlAccountName ?? "expense"} over {live.months} months.
                {live.status === "review" && " Publish the schedule to post its journals."}
              </p>
            )}
            <Link href={link(live._id)} className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
              {live.status === "review" ? "Review schedule" : "View schedule"}
              <ArrowRight size={14} strokeWidth={2.25} />
            </Link>
          </>
        ) : flagged && archived ? (
          <p className="text-content-secondary">
            Its schedule is archived.{" "}
            <Link href={link(archived._id)} className="font-bold text-accent hover:underline">
              Restore it on Month-End
            </Link>
            .
          </p>
        ) : flagged ? (
          // On the prepaid (fixed-asset) account but no schedule was made (best-effort on the server).
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)]">
            <p className="text-content-secondary">
              {fa ? "Its bill is on a fixed-asset account, but it has no depreciation schedule yet." : "Its bill is on the prepaid account, but it has no release schedule yet."}
            </p>
            <Button size="sm" variant="outline" onClick={() => setMarking(kind)}>
              Create schedule
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)]">
            <p className="text-content-secondary">Paid for more than a month, or bought an asset? Spread it over the months it covers.</p>
            <div className="flex flex-wrap gap-[var(--space-sm)]">
              <Button size="sm" variant="outline" onClick={() => setMarking("prepayment")}>
                Mark as prepayment
              </Button>
              <Button size="sm" variant="outline" onClick={() => setMarking("fixed_asset")}>
                Create asset
              </Button>
            </div>
          </div>
        )}
      </div>
      {marking && (
        <MarkAsPrepaymentModal
          invoice={invoice}
          kind={marking}
          recreate={marking === "fixed_asset" ? isFixedAsset : isPrepayment}
          onClose={() => setMarking(null)}
          onDone={async () => {
            setMarking(null);
            dispatch(getInvoiceDetails(invoice._id));
            return load(marking);
          }}
        />
      )}
    </div>
  );
}
