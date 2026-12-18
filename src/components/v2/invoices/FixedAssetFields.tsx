"use client";

import { Monitor } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Switch } from "@/components/ui/Switch";
import { useMonthEndAccounts } from "@/components/v2/monthEnd/shared";
import { useAppDispatch } from "@/store/hooks";
import { fetchMonthEndSettings } from "@/store/monthEnd/monthEndApi";

// "Treat as fixed asset" on the invoice review screen (beside the prepayment
// card). A fixed asset's bill stays on its fixed-asset GL account; posting it
// leaves a depreciation schedule on Month-End → Fixed assets, where the useful
// life is set (Scantrix_API prepayment.service.js, settleTreatment).

/**
 * Whether the switch is on — the API's rule (settleTreatment) seen from here.
 * The user's choice on this visit wins. A saved `true` holds while the GL is
 * a fixed-asset account; a saved `false` on a fixed-asset GL is the user's
 * earlier "off". Otherwise the GL turns it on only for a pending invoice
 * (never an edit of one already posted — that would rewrite a bill in the
 * books), when the company detects fixed assets and no line, charge or
 * discount is coded to another account (a mixed invoice isn't one asset).
 */
export function fixedAssetSwitchOn({
  choice,
  stored,
  storedGlFaCost,
  glFaCost,
  detection,
  posted = false,
  mixed = false,
}: {
  choice: boolean | null;
  stored: boolean | null | undefined;
  storedGlFaCost: boolean;
  glFaCost: boolean;
  detection: boolean;
  posted?: boolean;
  mixed?: boolean;
}): boolean {
  if (choice !== null) return choice;
  if (stored === true) return glFaCost;
  if (stored === false && storedGlFaCost) return false;
  return detection && !posted && !mixed && glFaCost;
}

/**
 * The fixed-asset account ids (GET /month-end/accounts tags) and whether the
 * company detects fixed assets. `ready` is false while loading and for anyone
 * the month-end API refuses (contributors: 403) — they see no banner or switch.
 */
export function useFixedAssetTags(enabled: boolean) {
  const dispatch = useAppDispatch();
  const { accounts, loaded } = useMonthEndAccounts(enabled);
  const [detection, setDetection] = useState<boolean | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void dispatch(fetchMonthEndSettings()).then((r) => {
      if (!cancelled) setDetection(fetchMonthEndSettings.fulfilled.match(r) ? r.payload.fixedAssetDetection !== false : null);
    });
    return () => {
      cancelled = true;
    };
  }, [dispatch, enabled]);

  const faCostIds = useMemo(() => new Set(accounts.filter((a) => a.uses.includes("fa_cost")).map((a) => a.qbAccountId)), [accounts]);
  return { ready: enabled && loaded && detection !== null, faCostIds, detection: detection === true };
}

interface Props {
  on: boolean;
  /** The invoice's GL account is a fixed-asset (cost) account. */
  glFaCost: boolean;
  /** The scanner flagged it (vendor mapped to a fixed-asset account). */
  detected: boolean;
  /** The company detects fixed assets (Month-End settings). */
  detection: boolean;
  glAccountName: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}

export function FixedAssetFields({ on, glFaCost, detected, detection, glAccountName, disabled, onChange }: Props) {
  const banner = detection && (glFaCost || detected);
  return (
    <div className="flex flex-col gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)]">
      {banner && (
        <div className="flex items-start gap-[var(--space-sm)] rounded-md border border-warning/40 bg-warning/10 p-[var(--space-sm)]">
          <Monitor size={18} strokeWidth={2} className="mt-0.5 shrink-0 text-content-primary" />
          <div className="min-w-0 text-body-sm text-content-primary">
            <p className="font-bold">Fixed asset detected</p>
            <p className="text-caption text-content-secondary">
              {glFaCost ? `${glAccountName || "The GL account"} is a fixed-asset account. ` : ""}
              {on
                ? "Posting it makes a depreciation schedule for you to finish on Month-End → Fixed assets."
                : "Turn on “Treat as fixed asset” to depreciate it; left off, it posts as a plain bill."}
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-[var(--space-md)] rounded-md border border-border bg-page p-[var(--space-sm)]">
        <div className="min-w-0">
          <p className="text-body-sm font-semibold text-content-primary">Treat as fixed asset</p>
          <p className="text-caption text-content-secondary">Post the bill to a fixed-asset account and depreciate it month by month (straight-line).</p>
        </div>
        <Switch checked={on} onChange={onChange} disabled={disabled} label="Treat as fixed asset" />
      </div>

      {on &&
        (glFaCost ? (
          <p className="text-caption text-content-secondary">
            Posts to: <span className="font-semibold text-content-primary">{glAccountName}</span>. Set its useful life and publish the schedule on
            Month-End → Fixed assets after posting.
          </p>
        ) : (
          <p className="text-caption font-semibold text-error">Pick a fixed-asset account as the GL account above.</p>
        ))}
    </div>
  );
}
