"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { BrandIcon } from "@/components/icons/BrandIcon";
import { Button } from "@/components/ui/Button";
import { showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  fetchQuickBooksAccounts,
  fetchQuickBooksTaxCodes,
  fetchQuickBooksVendors,
  getQuickBooksStatus,
  syncQuickBooksAccounts,
  syncQuickBooksTaxCodes,
  syncQuickBooksVendors,
} from "@/store/quickBooks/quickBooksApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

// The accounting software card with "Sync now" — moved verbatim from
// DashboardContentV2 (30 Nov) so the Invoices top row shows the same card.
// `syncInvoices` reloads the invoice list after a sync; `lastSyncedAt` is
// when that list last loaded.

const SYNC_COOLDOWN_MS = 2 * 60 * 1000;

function timeAgo(ms: number): string {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function AccountingSyncCard({ lastSyncedAt, syncInvoices }: { lastSyncedAt: number | null; syncInvoices: () => Promise<unknown> }) {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const accessToken: string | undefined = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const [syncingQB, setSyncingQB] = useState(false);
  const [lastQBSyncAt, setLastQBSyncAt] = useState<number | null>(null);
  const [, setSyncLabelTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setSyncLabelTick((t) => t + 1), 60000);
    return () => clearInterval(interval);
  }, []);

  const syncCooldownActive =
    lastQBSyncAt !== null && Date.now() - lastQBSyncAt < SYNC_COOLDOWN_MS;

  const handleSyncNow = async () => {
    if (!accessToken || !qbConnectionId || syncingQB) return;
    if (syncCooldownActive) {
      const secondsLeft = Math.ceil(
        (SYNC_COOLDOWN_MS - (Date.now() - (lastQBSyncAt ?? 0))) / 1000,
      );
      showToast(`Please wait ${secondsLeft}s before syncing again.`, "error");
      return;
    }
    setSyncingQB(true);
    try {
      const [, vendorsResult, accountsResult, taxCodesResult] =
        await Promise.all([
          dispatch(getQuickBooksStatus({ accessToken, qbConnectionId })),
          dispatch(syncQuickBooksVendors({ accessToken })),
          dispatch(syncQuickBooksAccounts({ accessToken })),
          dispatch(syncQuickBooksTaxCodes({ accessToken })),
        ]);
      const vendorsOk = syncQuickBooksVendors.fulfilled.match(vendorsResult);
      const accountsOk = syncQuickBooksAccounts.fulfilled.match(accountsResult);
      const taxCodesOk = syncQuickBooksTaxCodes.fulfilled.match(taxCodesResult);
      const okCount = [vendorsOk, accountsOk, taxCodesOk].filter(
        Boolean,
      ).length;

      await syncInvoices();

      // Sync only updates the backend's copy — reload the store's lists so
      // the review dropdowns, vendor dialog and search see what just synced.
      if (vendorsOk) dispatch(fetchQuickBooksVendors({ accessToken }));
      if (accountsOk) dispatch(fetchQuickBooksAccounts({ accessToken }));
      if (taxCodesOk) dispatch(fetchQuickBooksTaxCodes({ accessToken }));

      if (okCount === 3) {
        const vendorCount = vendorsOk
          ? vendorsResult.payload?.data?.count
          : undefined;
        const accountCount = accountsOk
          ? accountsResult.payload?.data?.count
          : undefined;
        const taxCodeCount = taxCodesOk
          ? taxCodesResult.payload?.data?.count
          : undefined;
        showToast(
          `Synced ${vendorCount ?? 0} vendor(s), ${accountCount ?? 0} GL account(s), and ${taxCodeCount ?? 0} tax code(s) from ${provider.name}.`,
          "success",
        );
      } else if (okCount > 0) {
        showToast(
          "Synced, but part of it failed. Try again in a moment.",
          "error",
        );
      } else {
        showToast(`Could not sync with ${provider.name}. Please try again.`, "error");
      }
    } finally {
      setLastQBSyncAt(Date.now());
      setSyncingQB(false);
    }
  };

  return (
    <div className="flex flex-col gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-lg)] shadow-sm">
      <div className="flex items-center gap-[var(--space-sm)]">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border">
          <BrandIcon name={provider.id} size={16} />
        </span>
        <h3 className="text-body-sm font-semibold text-content-primary">{provider.name}</h3>
        <span className="ml-auto inline-flex shrink-0 items-center gap-[var(--space-xs)] text-body-sm text-content-primary">
          <span className="h-2 w-2 rounded-full bg-status-success-text" aria-hidden />
          Synced
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)]">
        <p className="text-body-sm text-content-primary/70">{lastSyncedAt ? `Last synced ${timeAgo(lastSyncedAt)}` : "Not synced yet this session."}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={handleSyncNow}
          disabled={syncingQB || syncCooldownActive}
          title={syncCooldownActive ? "You can sync again in a couple of minutes." : undefined}
        >
          <RefreshCw size={16} strokeWidth={2.25} className={syncingQB ? "animate-spin" : ""} aria-hidden />
          {syncingQB ? "Syncing…" : "Sync now"}
        </Button>
      </div>
    </div>
  );
}
