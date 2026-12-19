"use client";

import { useRouter } from "next/navigation";
import { Repeat, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader, Tabs } from "@/components/v2/ui";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { fetchMonthEndList, fetchMonthEndSettings, fetchPrepayment } from "@/store/monthEnd/monthEndApi";
import type { AwaitingInvoiceDto, MonthEndSettingsDto, PrepaymentDto, ScheduleKind } from "@/store/monthEnd/monthEndApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";
import { showToast } from "@/lib/dialogManager";

import { ERROR_NOTE_CLASS } from "./shared";
import { AccrualModal } from "./AccrualModal";
import { AccrualsTab } from "./AccrualsTab";
import { FixedAssetsTab } from "./FixedAssetsTab";
import { MonthEndSettingsModal } from "./MonthEndSettingsModal";
import { PrepaymentScheduleModal } from "./PrepaymentScheduleModal";
import { PrepaymentsTab } from "./PrepaymentsTab";

// Month-End Adjustments (layout from the ScanTrix-X-Breifcase branch):
// Prepayments, Fixed assets and Accruals, one list of schedules split by `kind`.
// Owners, admins and accountants only (the API refuses contributors).
const POSTING_ROLES = new Set(["owner", "admin", "accountant"]);

// Accruals have no detection (they're made on this page).
const DETECTION_OFF: Record<Exclude<ScheduleKind, "accrual">, string> = {
  prepayment: "Prepayment detection is off — invoices are only treated as prepayments when you mark them on the invoice.",
  fixed_asset: "Fixed asset detection is off — invoices coded to a fixed-asset account only get a depreciation schedule when you mark them on the invoice.",
};

export function MonthEndContentV2({ openSchedule = null }: { openSchedule?: { id: string; kind: ScheduleKind } | null }) {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const provider = useActiveProvider();
  const connections = useAppSelector((state) => state.quickBooks.connections);
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const active = connections.length === 1 ? connections[0] : connections.find((c) => c._id === qbConnectionId);
  const activeId = active?._id ?? "";
  const canPost = POSTING_ROLES.has(active?.role ?? "");

  const [list, setList] = useState<{ forId: string; items: PrepaymentDto[]; awaiting: Partial<Record<ScheduleKind, AwaitingInvoiceDto[]>>; error: string }>({
    forId: "",
    items: [],
    awaiting: {},
    error: "",
  });
  const [settings, setSettings] = useState<MonthEndSettingsDto | null>(null);
  const [settingsError, setSettingsError] = useState("");
  // The company on screen now: a reply for one we've since left is dropped.
  const currentIdRef = useRef(activeId);
  currentIdRef.current = activeId;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selected, setSelected] = useState<PrepaymentDto | null>(null);
  // The accrual create form; `from` = re-accrue (prefilled from that accrual).
  const [newAccrual, setNewAccrual] = useState<{ from: PrepaymentDto | null } | null>(null);
  const [tab, setTab] = useState<ScheduleKind>(openSchedule?.kind ?? "prepayment");

  // Every kind at once: the tabs show each one's count.
  const load = useCallback(async () => {
    if (!activeId) return;
    const kinds = ["prepayment", "fixed_asset", "accrual"] as const;
    const results = await Promise.all(kinds.map((kind) => dispatch(fetchMonthEndList({ kind }))));
    if (currentIdRef.current !== activeId) return;
    const failed = results.find((r) => !fetchMonthEndList.fulfilled.match(r));
    if (failed) setList({ forId: activeId, items: [], awaiting: {}, error: (failed.payload as { message?: string } | undefined)?.message ?? "Couldn't load the schedules." });
    else
      setList({
        forId: activeId,
        items: results.flatMap((r) => (fetchMonthEndList.fulfilled.match(r) ? r.payload.prepayments : [])),
        awaiting: Object.fromEntries(results.map((r, n) => [kinds[n], fetchMonthEndList.fulfilled.match(r) ? r.payload.awaiting : []])),
        error: "",
      });
  }, [activeId, dispatch]);

  const loadSettings = useCallback(async () => {
    if (!activeId) return;
    setSettingsError("");
    const r = await dispatch(fetchMonthEndSettings());
    if (currentIdRef.current !== activeId) return;
    if (fetchMonthEndSettings.fulfilled.match(r)) setSettings(r.payload);
    else setSettingsError(r.payload?.message ?? "Couldn't load the month-end settings.");
  }, [activeId, dispatch]);

  useEffect(() => {
    void load();
    setSelected(null);
    setNewAccrual(null);
    setSettings(null);
    void loadSettings();
  }, [load, loadSettings]);

  // Opened from a link (?prepayment=<id> / ?asset=<id> / ?accrual=<id>): show that schedule
  // once. The URL is cleaned only once it opened (a refresh then doesn't reopen
  // it); a read that failed for any other reason than "not here" can be tried again.
  const [deepLink, setDeepLink] = useState<{ id: string; kind: ScheduleKind; error: string } | null>(openSchedule ? { ...openSchedule, error: "" } : null);
  const openDeepLink = useCallback(async () => {
    if (!deepLink || !activeId) return;
    setDeepLink({ ...deepLink, error: "" });
    const r = await dispatch(fetchPrepayment({ id: deepLink.id, kind: deepLink.kind }));
    // The company changed while it loaded: not this one's to open.
    if (currentIdRef.current !== activeId) return;
    if (fetchPrepayment.fulfilled.match(r)) {
      setSelected(r.payload);
      setDeepLink(null);
      router.replace("/month-end");
    } else if (r.payload?.statusCode === 404) {
      setDeepLink(null);
      router.replace("/month-end");
      showToast("That schedule isn't in this company — pick its company in the header.", "warning");
    } else {
      setDeepLink({ ...deepLink, error: r.payload?.message ?? "Couldn't open that schedule." });
    }
  }, [deepLink, activeId, dispatch, router]);
  useEffect(() => {
    if (deepLink && !deepLink.error) void openDeepLink();
    // Once per company (and on Try again, via the button).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Only for the company it belongs to (a late poll reply must not drop one
  // company's schedule into another's list).
  const onChange = useCallback(
    (next: PrepaymentDto) =>
      setList((l) =>
        l.forId !== currentIdRef.current
          ? l
          : { ...l, items: l.items.some((p) => p._id === next._id) ? l.items.map((p) => (p._id === next._id ? next : p)) : [next, ...l.items] },
      ),
    [],
  );

  // A schedule still posting or removing journals in the background (its
  // modal closed, or opened elsewhere): keep the list following it.
  const anyRunning = list.forId === activeId && list.items.some((p) => p.posting);
  useEffect(() => {
    if (!anyRunning || selected) return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [anyRunning, selected, list, load]);

  if (!activeId) {
    return (
      <div className="w-full p-[var(--space-md)] sm:p-[var(--space-lg)]">
        <PageHeader title="Month-End Adjustments" subtitle="Prepayments released, fixed assets depreciated and expenses accrued month by month." />
        <EmptyState icon={<Repeat size={28} strokeWidth={1.75} />} title="Pick a company" description="Choose a company in the header to see its month-end schedules." />
      </div>
    );
  }

  const items = list.forId === activeId ? list.items : [];
  const ofKind = (kind: ScheduleKind) => items.filter((p) => p.kind === kind);
  const awaitingOf = (kind: ScheduleKind) => (list.forId === activeId ? list.awaiting[kind] ?? [] : []);
  const toReview = (kind: ScheduleKind) => ofKind(kind).filter((p) => p.displayStatus === "review").length + awaitingOf(kind).length;
  return (
    <div className="w-full p-[var(--space-md)] sm:p-[var(--space-lg)]">
      <PageHeader
        title="Month-End Adjustments"
        subtitle={`Prepaid invoices are released month by month, fixed assets depreciated and unbilled expenses accrued; publish a schedule to post all its journals to ${provider.name} at once.`}
        action={
          <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)} disabled={!settings} className="shrink-0">
            <SlidersHorizontal size={16} strokeWidth={2.25} />
            Settings
          </Button>
        }
      />

      <div className="mt-[var(--space-lg)] max-w-full overflow-x-auto">
        <Tabs
          items={[
            { value: "prepayment", label: "Prepayments", count: toReview("prepayment"), countSuffix: "to review" },
            { value: "fixed_asset", label: "Fixed assets", count: toReview("fixed_asset"), countSuffix: "to review" },
            { value: "accrual", label: "Accruals", count: ofKind("accrual").filter((a) => a.needsAttention).length, countSuffix: "need attention" },
          ]}
          value={tab}
          onChange={(v) => setTab(v as ScheduleKind)}
        />
      </div>

      <div className="mt-[var(--space-md)] flex flex-col gap-[var(--space-md)]">
        {list.forId === activeId && list.error && (
          <p className={`${ERROR_NOTE_CLASS} flex flex-wrap items-center gap-[var(--space-sm)]`}>
            {list.error}
            <button
              type="button"
              onClick={() => {
                void load();
                if (!settings) void loadSettings();
              }}
              className="font-bold underline"
            >
              Try again
            </button>
          </p>
        )}
        {settingsError && (
          <p className={`${ERROR_NOTE_CLASS} flex flex-wrap items-center gap-[var(--space-sm)]`}>
            {settingsError}
            <button type="button" onClick={() => void loadSettings()} className="font-bold underline">
              Try again
            </button>
          </p>
        )}
        {deepLink?.error && (
          <p className={`${ERROR_NOTE_CLASS} flex flex-wrap items-center gap-[var(--space-sm)]`}>
            Couldn&apos;t open that schedule: {deepLink.error}
            <button type="button" onClick={() => void openDeepLink()} className="font-bold underline">
              Try again
            </button>
          </p>
        )}
        {settings && tab !== "accrual" && !(tab === "fixed_asset" ? settings.fixedAssetDetection : settings.prepaymentDetection) && (
          <p className="rounded-md border border-border bg-surface-alt p-[var(--space-sm)] text-caption text-content-secondary">{DETECTION_OFF[tab]}</p>
        )}
        {tab === "accrual" ? (
          <AccrualsTab
            accruals={ofKind("accrual")}
            loading={list.forId !== activeId}
            failed={list.forId === activeId && !!list.error}
            canPost={canPost}
            onOpen={setSelected}
            onNew={(from) => setNewAccrual({ from: from ?? null })}
            onChange={onChange}
          />
        ) : tab === "fixed_asset" ? (
          <FixedAssetsTab
            assets={ofKind("fixed_asset")}
            awaiting={awaitingOf("fixed_asset")}
            loading={list.forId !== activeId}
            failed={list.forId === activeId && !!list.error}
            onOpen={setSelected}
          />
        ) : (
          <PrepaymentsTab
            prepayments={ofKind("prepayment")}
            awaiting={awaitingOf("prepayment")}
            loading={list.forId !== activeId}
            failed={list.forId === activeId && !!list.error}
            onOpen={setSelected}
          />
        )}
      </div>

      {(selected?.kind === "accrual" || newAccrual) && (
        <AccrualModal
          key={selected?._id ?? `new-${newAccrual?.from?._id ?? ""}`}
          accrual={selected}
          from={newAccrual?.from}
          canPost={canPost}
          onClose={() => {
            setSelected(null);
            setNewAccrual(null);
            void load();
          }}
          onChange={onChange}
          onReaccrue={(from) => {
            setSelected(null);
            setNewAccrual({ from });
          }}
        />
      )}
      {selected && selected.kind !== "accrual" && (
        <PrepaymentScheduleModal
          key={selected._id}
          prepayment={selected}
          canPost={canPost}
          onClose={() => {
            setSelected(null);
            // A job may still be running (or have finished) since the modal last
            // looked — the list catches up rather than showing an old status.
            void load();
          }}
          onChange={onChange}
        />
      )}
      {settingsOpen && settings && (
        <MonthEndSettingsModal settings={settings} canEdit={canPost} onClose={() => setSettingsOpen(false)} onSaved={setSettings} />
      )}
    </div>
  );
}
