"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { connectQuickBooks } from "@/store/quickBooks/quickBooksApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

/**
 * "QuickBooks Needs Reconnecting" / "Accounting Software Not Connected", with
 * one click to fix it. Moved out of the old Dashboard (14 Dec) so the new
 * Dashboard shows the same warning: without it, a company whose connection
 * broke would lose the only prompt to reconnect.
 */
export function ConnectionBanner() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const provider = useActiveProvider();
  const accessToken: string | undefined = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const { connected, statusLoading, qbConnectionId, disconnectReason } = useAppSelector((state) => state.quickBooks);
  const needsReconnect = disconnectReason === "reconnect_required";
  const [connecting, setConnecting] = useState(false);

  // Holds the last settled decision while a status/connections check is in
  // flight — every such check (Sync now, the shell's connections refresh)
  // flips statusLoading, which made the banner blink out and back in.
  const [show, setShow] = useState(!statusLoading && !connected);
  if (!statusLoading && show !== !connected) setShow(!connected);

  if (!show) return null;

  const handleConnect = async () => {
    if (!accessToken || connecting) return;
    // Nothing connected yet: the user picks QuickBooks or Xero on Integrations.
    // Reconnect re-authorises the active connection with its own software.
    if (!(needsReconnect && qbConnectionId)) {
      router.push("/accounting-software");
      return;
    }
    setConnecting(true);
    try {
      const result = await dispatch(connectQuickBooks({ accessToken, qbConnectionId }));
      if (connectQuickBooks.fulfilled.match(result)) {
        const authUrl = result.payload?.data?.authUrl;
        if (authUrl) {
          window.location.href = authUrl;
          return;
        }
        showToast(`Could not start ${provider.name} connection. Please try again.`, "error");
      } else {
        showToast(typeof result.payload === "string" ? result.payload : `Could not start ${provider.name} connection.`, "error");
      }
    } finally {
      setConnecting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleConnect}
      disabled={connecting}
      className="flex min-h-11 w-full items-center justify-between rounded-lg border border-status-warning-border bg-status-warning-bg p-[var(--space-md)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
    >
      <div>
        <p className="font-bold text-status-warning-text">{needsReconnect ? `${provider.name} Needs Reconnecting` : "Accounting Software Not Connected"}</p>
        <p className="mt-[var(--space-xs)] text-caption text-text-secondary">
          {connecting
            ? "Connecting…"
            : needsReconnect
              ? `${provider.name} revoked access to this connection. Reconnect to resume syncing and posting.`
              : "Connect QuickBooks or Xero to sync vendors and post invoices."}
        </p>
      </div>
      <ArrowRight size={20} strokeWidth={2} className="shrink-0 text-status-warning-text" aria-hidden />
    </button>
  );
}
