"use client";

import Link from "next/link";
import { ArrowRight, Lock, Settings, Check, CreditCard } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";

import { cardLabel } from "@/lib/cardLabel";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { Spinner } from "@/components/ui/Spinner";
import { ErrorState } from "@/components/ui/ErrorState";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  fetchMySubscription,
  openBillingPortal,
  confirmCheckout,
  startOwnerCardSetup,
  confirmOwnerCardSetup,
  fetchScheduledChange,
  cancelScheduledChange,
  type ScheduledPlanChange,
} from "@/store/subscription/subscriptionApi";
import { ExtraSlotsCardV2 } from "./ExtraSlotsCardV2";
import { CouponCardV2 } from "./CouponCardV2";

const STATUS_META: Record<string, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-success/10 text-success" },
  trialing: { label: "Trial", className: "bg-primary/10 text-primary" },
  past_due: { label: "Past Due", className: "bg-warning/10 text-warning" },
  canceled: { label: "Canceled", className: "bg-background-alt text-text-secondary" },
  expired: { label: "Expired", className: "bg-error/10 text-error" },
};

const PLAN_FEATURES: Record<string, string[]> = {
  trial: [
    "Unlimited scans during trial",
    "Unlimited team members",
    "1 QuickBooks or Xero slot",
  ],
  standard: [
    "Unlimited scans & automated push",
    "Unlimited team members",
    "1 QuickBooks or Xero slot",
    "Automated GL codes & tax rules",
    "High-speed OCR (99.2% accuracy)",
    "Multi-currency CAD & USD support",
  ],
  enterprise: [
    "Unlimited entity consolidated view",
    "Unlimited QuickBooks / Xero slots",
    "Claude MCP & Custom ERP API sync",
    "Custom audit logs & role permissions",
    "Dedicated CPA support & onboarding",
  ],
};

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function SubscriptionStatusContentV2() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const searchParams = useSearchParams();
  const subscription = useAppSelector((state) => state.subscription.subscription);
  const loading = useAppSelector((state) => state.subscription.subscriptionLoading);
  const error = useAppSelector((state) => state.subscription.subscriptionError);
  const [openingPortal, setOpeningPortal] = useState(false);
  // A move down waiting for the period end (a team admin queued it, or Manage billing).
  const [scheduledChange, setScheduledChange] = useState<ScheduledPlanChange | null>(null);
  const [cancellingChange, setCancellingChange] = useState(false);
  // Sales tax is on, but this plan (from before) isn't charged it yet.
  const [taxPending, setTaxPending] = useState(false);
  const webPlanLive =
    subscription?.provider === "stripe" && (subscription.status === "active" || subscription.status === "past_due");

  useEffect(() => {
    if (!webPlanLive) return;
    let live = true;
    dispatch(fetchScheduledChange()).then((result) => {
      if (live && fetchScheduledChange.fulfilled.match(result)) {
        setScheduledChange(result.payload.scheduledChange);
        setTaxPending(result.payload.taxPending);
      }
    });
    return () => {
      live = false;
    };
  }, [webPlanLive, subscription?.plan, subscription?.billingInterval, dispatch]);

  const handleCancelScheduledChange = async () => {
    if (!scheduledChange) return;
    const confirmed = await confirmDialog({
      title: "Cancel the scheduled change?",
      message: `Your plan won't move to ${scheduledChange.planName} (${scheduledChange.billingInterval}) on ${formatDate(scheduledChange.at)}. It keeps renewing as it is.`,
      confirmLabel: "Cancel the change",
      cancelLabel: "Keep it",
    });
    if (!confirmed) return;
    setCancellingChange(true);
    const result = await dispatch(cancelScheduledChange());
    setCancellingChange(false);
    if (cancelScheduledChange.fulfilled.match(result)) {
      setScheduledChange(null);
      showToast(result.payload, "success");
    } else {
      showToast(result.payload?.message || "Could not cancel the scheduled change.", "error");
    }
  };

  useEffect(() => {
    dispatch(fetchMySubscription());
  }, [dispatch]);

  useEffect(() => {
    const checkoutStatus = searchParams.get("checkout");
    const sessionId = searchParams.get("session_id");

    if (checkoutStatus === "success" && sessionId) {
      router.replace("/subscription");

      // Revisiting this exact success URL (browser back/forward, a stale
      // bookmark, or a hard refresh before the replace above lands) must not
      // re-confirm and re-toast for a session_id already handled this tab.
      const confirmedKey = `checkout_confirmed_${sessionId}`;
      const alreadyConfirmed = typeof window !== "undefined" && sessionStorage.getItem(confirmedKey) === "1";
      if (alreadyConfirmed) return;
      if (typeof window !== "undefined") sessionStorage.setItem(confirmedKey, "1");

      dispatch(confirmCheckout(sessionId)).then((result) => {
        // Forced: the mount fetch may still be in flight, started before the
        // confirm, and would otherwise make this one a skipped duplicate.
        dispatch(fetchMySubscription({ force: true }));
        if (confirmCheckout.fulfilled.match(result)) {
          // Not paid yet (3DS, a bank debit): the webhook applies it once it clears.
          if (result.payload?.data?.processing) showToast(result.payload.message, "info");
          else showToast("Subscription confirmed — you're all set!", "success");
        } else {
          const payload = result.payload as { message?: string } | undefined;
          showToast(
            payload?.message || "Payment received — confirming your subscription is taking a little longer than usual. Refresh in a moment.",
            "error"
          );
        }
      });
    } else if (checkoutStatus === "cancelled") {
      router.replace("/subscription");
    }

    // Back from Stripe's card page ("Use my card").
    const cardStatus = searchParams.get("card");
    if (cardStatus === "success" && sessionId) {
      router.replace("/subscription");
      const confirmedKey = `card_confirmed_${sessionId}`;
      if (typeof window !== "undefined" && sessionStorage.getItem(confirmedKey) === "1") return;
      if (typeof window !== "undefined") sessionStorage.setItem(confirmedKey, "1");
      dispatch(confirmOwnerCardSetup(sessionId)).then((result) => {
        dispatch(fetchMySubscription({ force: true }));
        if (confirmOwnerCardSetup.fulfilled.match(result)) showToast(result.payload, "success");
        else showToast(result.payload?.message || "Could not put your card on the plan. Please try again.", "error");
      });
    } else if (cardStatus === "cancelled") {
      router.replace("/subscription");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Your own card on your plan (Stripe's page) — from then on it pays.
  const handleUseMyCard = async () => {
    const confirmed = await confirmDialog({
      title: "Pay with your own card?",
      message:
        "You'll enter your card on Stripe's secure page. It then pays for every renewal and any upgrade or extra slots" +
        (subscription?.paidBy ? `, instead of ${subscription.paidBy.name}'s card.` : ".") +
        (subscription?.status === "past_due" ? " What's overdue is charged to it right away." : ""),
      confirmLabel: "Continue to Stripe",
    });
    if (!confirmed) return;
    const result = await dispatch(startOwnerCardSetup());
    if (startOwnerCardSetup.fulfilled.match(result)) window.location.href = result.payload;
    else showToast(result.payload?.message || "Could not open the card page.", "error");
  };

  const handleManageSubscription = async () => {
    setOpeningPortal(true);
    try {
      const result = await dispatch(openBillingPortal());
      if (openBillingPortal.fulfilled.match(result)) {
        window.location.href = result.payload.data.url;
      } else {
        const payload = result.payload as { message?: string } | undefined;
        showToast(payload?.message || "Could not open billing portal. Please try again.", "error");
      }
    } finally {
      setOpeningPortal(false);
    }
  };

  if (loading && !subscription) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner size="md" />
      </div>
    );
  }

  if (error && !subscription) {
    return (
      <div className="mx-auto max-w-3xl p-[var(--space-lg)]">
        <ErrorState message={error} onRetry={() => dispatch(fetchMySubscription())} />
      </div>
    );
  }

  if (!subscription) return null;

  const statusMeta = STATUS_META[subscription.status] ?? { label: subscription.status, className: "bg-background-alt text-text-secondary" };
  const billingLabel =
    subscription.plan === "trial"
      ? "Free trial"
      : `${subscription.billingInterval === "yearly" ? "Yearly" : "Monthly"} billing`;
  const planFeatures = PLAN_FEATURES[subscription.plan] || [];

  return (
    <div className="mx-auto max-w-3xl p-[var(--space-lg)]">
      <div className="flex flex-col gap-[var(--space-lg)]">
        {/* Hero: Current Plan Overview */}
        <div>
          <h1 className="mb-[var(--space-md)] text-h2 font-bold text-trust-navy">Your Subscription</h1>
          <div className="rounded-2xl border border-primary/30 bg-gradient-to-br from-primary/5 to-primary/10 p-[var(--space-lg)]">
            <div className="flex flex-col gap-[var(--space-md)]">
              <div className="flex flex-wrap items-baseline justify-between gap-[var(--space-md)]">
                <div>
                  <p className="text-caption font-semibold uppercase tracking-wide text-text-secondary">Current plan</p>
                  <h2 className="mt-[var(--space-xs)] text-h2 font-bold text-trust-navy">{subscription.planName}</h2>
                </div>
                <span className={`flex shrink-0 items-center gap-[var(--space-xs)] rounded-full px-[var(--space-md)] py-[var(--space-xs)] text-caption font-bold ${statusMeta.className}`}>
                  <span className="h-2 w-2 rounded-full bg-current" />
                  {statusMeta.label}
                </span>
              </div>

              {/* Plan Details Grid */}
              <div className="grid grid-cols-2 gap-[var(--space-md)] sm:grid-cols-3">
                <div className="rounded-lg bg-surface/60 p-[var(--space-sm)]">
                  <p className="text-caption text-text-secondary">Billing</p>
                  <p className="mt-1 text-body-sm font-bold text-text-primary">{billingLabel}</p>
                </div>
                <div className="rounded-lg bg-surface/60 p-[var(--space-sm)]">
                  <p className="text-caption text-text-secondary">
                    {subscription.plan === "trial" ? "Trial ends" : subscription.endsAt ? "Ends" : "Next billing"}
                  </p>
                  <p className="mt-1 text-body-sm font-bold text-text-primary">
                    {formatDate(
                      subscription.plan === "trial" ? subscription.trialEndsAt : subscription.endsAt ?? subscription.currentPeriod?.end,
                    )}
                  </p>
                </div>
                <div className="rounded-lg bg-surface/60 p-[var(--space-sm)]">
                  <p className="text-caption text-text-secondary">Accounting slots</p>
                  <p className="mt-1 text-body-sm font-bold text-text-primary">
                    {subscription.slotsUsed}/{subscription.maxSlots}
                    {subscription.addonSlots > 0 && (
                      <span className="ml-1 font-normal text-text-secondary">
                        ({subscription.baseSlots} + {subscription.addonSlots} extra)
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {subscription.paidBy && (
                <div className="flex flex-col gap-[var(--space-xs)] rounded-lg border border-primary/30 bg-surface/60 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    <span className="font-bold text-text-primary">{subscription.paidBy.name}</span> (an admin on your team) pays
                    for this plan with their card
                    {subscription.paidBy.card && ` (${cardLabel(subscription.paidBy.card)})`}
                    . Renewals, upgrades and extra slots are charged to it. Your team admins can manage the plan from the Team page
                    too.
                  </p>
                  <button type="button" onClick={handleUseMyCard} className="self-start text-body-sm font-semibold text-primary hover:underline">
                    Pay with my own card instead
                  </button>
                </div>
              )}

              {subscription.payerLeft && (
                <div className="flex flex-col gap-[var(--space-xs)] rounded-lg border border-warning/30 bg-warning/5 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    <span className="font-bold text-text-primary">{subscription.payerLeft.name}</span> left your team, so their card
                    came off your plan.{" "}
                    {subscription.endsAt
                      ? `With no card of yours on file, the plan ends on ${formatDate(subscription.endsAt)}. Add your card to keep it.`
                      : "Your own card on file pays for it now."}
                  </p>
                  {subscription.endsAt && (
                    <button type="button" onClick={handleUseMyCard} className="self-start text-body-sm font-semibold text-primary hover:underline">
                      Add my card
                    </button>
                  )}
                </div>
              )}

              {scheduledChange && (
                <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] rounded-lg border border-primary/30 bg-surface/60 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    Moves to{" "}
                    <span className="font-bold text-text-primary">
                      {scheduledChange.planName} ({scheduledChange.billingInterval})
                    </span>{" "}
                    on {formatDate(scheduledChange.at)}.
                  </p>
                  <button
                    type="button"
                    onClick={handleCancelScheduledChange}
                    disabled={cancellingChange}
                    className="text-body-sm font-semibold text-primary hover:underline disabled:opacity-60"
                  >
                    {cancellingChange ? <Spinner size="sm" /> : "Cancel change"}
                  </button>
                </div>
              )}

              {taxPending && (
                <div className="flex flex-col gap-[var(--space-xs)] rounded-lg border border-border bg-surface/60 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    Sales tax isn&apos;t charged on your plan yet because we don&apos;t have your billing address. Confirm your card
                    with its billing address and tax is added from your next renewal.
                  </p>
                  <button type="button" onClick={handleUseMyCard} className="self-start text-body-sm font-semibold text-primary hover:underline">
                    Add billing address
                  </button>
                </div>
              )}

              {subscription.endsAt && !subscription.payerLeft && (
                <div className="rounded-lg border border-warning/30 bg-warning/5 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    Cancelled. The plan ends on <span className="font-bold text-text-primary">{formatDate(subscription.endsAt)}</span>
                    . Resume it in Manage billing to keep it.
                  </p>
                </div>
              )}

              {subscription.downgradeAvailableAt && (
                <div className="rounded-lg border border-warning/30 bg-warning/5 px-[var(--space-md)] py-[var(--space-sm)]">
                  <p className="text-body-sm text-text-secondary">
                    Downgrade available on <span className="font-bold text-text-primary">{formatDate(subscription.downgradeAvailableAt)}</span>
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Plan Features */}
        {/* {planFeatures.length > 0 && (
          <div>
            <h3 className="mb-[var(--space-md)] text-h3 font-bold text-trust-navy">Plan features</h3>
            <div className="flex flex-wrap gap-[var(--space-sm)]">
              {planFeatures.map((feature) => (
                <div key={feature} className="flex flex-1 min-w-[200px] gap-[var(--space-sm)] rounded-lg border border-border bg-surface p-[var(--space-md)]">
                  <Check size={20} strokeWidth={2.5} className="shrink-0 text-success" />
                  <span className="text-body-sm text-text-primary">{feature}</span>
                </div>
              ))}
            </div>
          </div>
        )} */}

        {subscription.addon && (
          <ExtraSlotsCardV2 subscription={subscription} startWithOneMore={searchParams.get("addSlot") === "1"} />
        )}

        <CouponCardV2 subscription={subscription} />

        {/* Connected Companies */}
        {subscription.slots.length > 0 && (
          <div>
            <h3 className="mb-[var(--space-md)] text-h3 font-bold text-trust-navy">Connected companies</h3>
            <div className="flex flex-col gap-[var(--space-sm)]">
              {subscription.slots.map((slot) => (
                <div
                  key={slot.qbConnectionId}
                  className="flex flex-wrap items-start justify-between gap-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-md)]"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-text-primary">{slot.name}</p>
                    <p className="text-caption text-text-secondary">Realm ID: {slot.realmId}</p>
                  </div>
                  {slot.locked && (
                    <span className="flex shrink-0 items-center gap-1 rounded-full bg-warning/10 px-[var(--space-sm)] py-[var(--space-xs)] text-caption font-bold text-warning">
                      <Lock size={12} strokeWidth={2.5} />
                      Locked until {formatDate(slot.unlockAt)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col gap-[var(--space-sm)]">
          <Link
            href="/plans"
            className="flex items-center justify-center gap-[var(--space-sm)] rounded-lg bg-primary px-[var(--space-md)] py-[var(--space-md)] font-semibold text-white transition-opacity hover:opacity-90"
          >
            View all plans <ArrowRight size={18} strokeWidth={2} />
          </Link>
          {subscription.provider === "stripe" && subscription.status === "past_due" && (
            <button
              type="button"
              onClick={handleUseMyCard}
              className="flex items-center justify-center gap-[var(--space-sm)] rounded-lg border border-border bg-surface px-[var(--space-md)] py-[var(--space-md)] font-semibold text-text-primary transition-opacity hover:bg-surface-alt"
            >
              <CreditCard size={18} strokeWidth={2} />
              Pay now with my card
            </button>
          )}
          {subscription.provider === "stripe" && (
            <button
              type="button"
              onClick={handleManageSubscription}
              disabled={openingPortal}
              className="flex items-center justify-center gap-[var(--space-sm)] rounded-lg border border-border bg-surface px-[var(--space-md)] py-[var(--space-md)] font-semibold text-text-primary transition-opacity hover:bg-surface-alt disabled:opacity-60"
            >
              {openingPortal ? (
                <Spinner size="sm" />
              ) : (
                <>
                  <Settings size={18} strokeWidth={2} />
                  Manage billing
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
