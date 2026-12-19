"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { localToday } from "@/components/v2/bankTransactions/listView";
import { DataTable, Modal, ModalDefinitionRow } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  archivePrepayment,
  createAccrual,
  fetchPrepayment,
  matchAccrual,
  publishPrepayment,
  reopenAccrual,
  retryPrepayment,
  unarchivePrepayment,
  unmatchAccrual,
  updatePrepayment,
  writeOffAccrual,
} from "@/store/monthEnd/monthEndApi";
import type { AccrualBody, MonthEndRequestError, PrepaymentDto, PrepaymentEntryDto, PrepaymentPatch } from "@/store/monthEnd/monthEndApi";
import { fetchQuickBooksVendors } from "@/store/quickBooks/quickBooksApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

import { accountOptionsFor, accrualActualLabel, accrualFieldsError, dateLabel, defaultAccrualDates, formatMoney, varianceLabel } from "./format";
import { CreateAccountRow } from "./MonthEndSettingsModal";
import { JournalCell } from "./PrepaymentScheduleModal";
import { AccrualStatusBadge, ERROR_NOTE_CLASS, NOTE_CLASS, SECTION_TITLE_CLASS, SelectField, TextField, useMonthEndAccounts } from "./shared";

const POLL_MS = 2000;

interface Props {
  /** null = a new accrual. */
  accrual: PrepaymentDto | null;
  /** A new accrual prefilled from this one (re-accrue), on today's default dates. */
  from?: PrepaymentDto | null;
  canPost: boolean;
  onClose: () => void;
  onChange: (accrual: PrepaymentDto) => void;
  onReaccrue: (from: PrepaymentDto) => void;
}

interface Form {
  vendorId: string;
  description: string;
  pnlAccountId: string;
  /** "" = the company default. */
  balanceAccountId: string;
  amount: string;
  accrualDate: string;
  reversalDate: string;
  recurring: boolean;
}

// A draft's own fields; a new one (or a re-accrual) gets today's default dates.
const formOf = (a: PrepaymentDto | null | undefined, draft: boolean): Form => {
  const d = defaultAccrualDates(localToday());
  return {
    vendorId: a?.vendorDbId ?? "",
    description: a?.description ?? "",
    pnlAccountId: a?.pnlAccountId ?? "",
    balanceAccountId: a?.balanceAccountId ?? "",
    amount: a?.estimate != null ? a.estimate.toFixed(2) : "",
    accrualDate: draft && a?.accrualDate ? a.accrualDate : d.accrualDate,
    reversalDate: draft && a?.reversalDate ? a.reversalDate : d.reversalDate,
    recurring: draft ? !!a?.recurring : false,
  };
};

const bodyOf = (f: Form): AccrualBody => ({
  vendorId: f.vendorId,
  description: f.description.trim(),
  pnlAccountId: f.pnlAccountId,
  amount: Number(f.amount),
  ...(f.balanceAccountId && { balanceAccountId: f.balanceAccountId }),
  accrualDate: f.accrualDate,
  reversalDate: f.reversalDate,
  recurring: f.recurring,
});

// What changed on a saved draft, as the PATCH body.
const patchOf = (p: PrepaymentDto, f: Form): PrepaymentPatch => {
  const saved = formOf(p, true);
  const body = bodyOf(f);
  const patch: PrepaymentPatch = {};
  (Object.keys(saved) as (keyof Form)[]).forEach((k) => {
    if (f[k] === saved[k] || (k === "amount" && Math.round(Number(f.amount) * 100) === Math.round((p.estimate ?? 0) * 100))) return;
    if (k === "balanceAccountId") patch.balanceAccountId = f.balanceAccountId || null;
    else (patch as Record<string, unknown>)[k] = body[k as keyof AccrualBody];
  });
  return patch;
};

type Busy = "" | "save" | "publish" | "retry" | "archive" | "unarchive" | "writeOff" | "reopen" | `match:${string}` | `unmatch:${string}`;
type Result = { ok: true; value: PrepaymentDto } | { ok: false; error: MonthEndRequestError };

export function AccrualModal({ accrual, from = null, canPost, onClose, onChange, onReaccrue }: Props) {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const [p, setP] = useState<PrepaymentDto | null>(accrual);
  const [form, setForm] = useState<Form>(() => formOf(accrual ?? from, !!accrual));
  const [busy, setBusy] = useState<Busy>("");
  const [error, setError] = useState("");
  const [pollTick, setPollTick] = useState(0);
  // Per candidate bill: the amount typed and whether it settles the accrual.
  const [picks, setPicks] = useState<Record<string, { amount: string; final: boolean }>>({});

  const editing = canPost && (!p || p.status === "review");
  const { accounts, loaded, reload } = useMonthEndAccounts(editing);
  const vendors = useAppSelector((s) => s.quickBooks.vendors);
  const vendorsFor = useAppSelector((s) => s.quickBooks.vendorsConnectionId);
  const vendorsLoading = useAppSelector((s) => s.quickBooks.vendorsLoading);
  const qbConnectionId = useAppSelector((s) => s.quickBooks.qbConnectionId);
  const accessToken = useAppSelector((s) => s.auth.user?.data?.accessToken);
  useEffect(() => {
    if (editing && accessToken && qbConnectionId && vendorsFor !== qbConnectionId && !vendorsLoading) void dispatch(fetchQuickBooksVendors({ accessToken }));
    // Once per open (the thunk itself refuses a second concurrent fetch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const vendorOptions = vendors.map((v) => ({ value: v._id, label: v.displayName }));
  if (p?.vendorDbId && !vendorOptions.some((v) => v.value === p.vendorDbId)) vendorOptions.unshift({ value: p.vendorDbId, label: p.vendorName ?? "This vendor" });
  const liabilities = accountOptionsFor(accounts, "liability", [p?.balanceAccountId]);
  const pnlAccounts = accountOptionsFor(accounts, "expense", [p?.pnlAccountId]);
  const nameOf = (id: string) => accounts.find((a) => a.qbAccountId === id)?.name;
  const dirty = !p || Object.keys(patchOf(p, form)).length > 0;
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  const apply = useCallback(
    (next: PrepaymentDto) => {
      setP(next);
      setForm(formOf(next, true));
      onChange(next);
    },
    [onChange],
  );

  // While both journals are posted (or removed) in the background, follow along.
  // shortcut: copied from PrepaymentScheduleModal's poll effect, extract a hook if a third modal needs it.
  useEffect(() => {
    if (!p?.posting) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await dispatch(fetchPrepayment({ id: p._id, kind: "accrual" }));
      if (cancelled) return;
      if (!fetchPrepayment.fulfilled.match(result)) {
        setPollTick((t) => t + 1);
        return;
      }
      apply(result.payload);
      const s = result.payload;
      if (s.posting) return;
      if (s.status === "archived") showToast(`Accrual archived — its journals were removed from ${provider.name}.`, "success");
      else if (s.lastErrorCode === "REMOVE_FAILED") showToast(s.lastError ?? "Some journals couldn't be removed.", "error");
      else if (s.status === "review") showToast(s.lastError ?? `Nothing could be posted to ${provider.name}.`, "error");
      else if (s.failedCount > 0) showToast(`${s.postedCount} journal posted, ${s.failedCount} not — see the accrual.`, "warning");
      else showToast(`Accrual and reversal posted to ${provider.name}.`, "success");
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [p, pollTick, dispatch, apply, provider.name]);

  const run = async (kind: Busy, thunk: () => Promise<Result>) => {
    setBusy(kind);
    setError("");
    const result = await thunk();
    setBusy("");
    if (!result.ok) {
      setError(result.error.message);
      return null;
    }
    apply(result.value);
    return result.value;
  };
  // Any accrual thunk returning the accrual: dispatch and unwrap.
  const call = async (r: { payload?: unknown; meta: { requestStatus: string } }): Promise<Result> =>
    r.meta.requestStatus === "fulfilled"
      ? { ok: true, value: r.payload as PrepaymentDto }
      : { ok: false, error: (r.payload as MonthEndRequestError | undefined) ?? { message: "Something went wrong." } };

  /** Create, or save the draft's changes; the accrual as saved, or null. */
  const save = async (): Promise<PrepaymentDto | null> => {
    if (p && !dirty) return p;
    const invalid = !form.vendorId
      ? "Pick the vendor."
      : !form.description.trim()
        ? "Describe what's being accrued."
        : !form.pnlAccountId
          ? "Pick the expense account."
          : accrualFieldsError(form.amount, form.accrualDate, form.reversalDate);
    if (invalid) {
      setError(invalid);
      return null;
    }
    return run("save", async () => call(p ? await dispatch(updatePrepayment({ id: p._id, kind: "accrual", patch: patchOf(p, form), generation: p.generation })) : await dispatch(createAccrual(bodyOf(form)))));
  };

  const simple = (kind: "publish" | "retry" | "archive" | "unarchive" | "writeOff" | "reopen", id: string) => {
    const thunk = { publish: publishPrepayment, retry: retryPrepayment, archive: archivePrepayment, unarchive: unarchivePrepayment, writeOff: writeOffAccrual, reopen: reopenAccrual }[kind];
    return run(kind, async () => call(await dispatch(thunk({ id, kind: "accrual" }))));
  };

  // "Post both entries together" (PRD C2): save, warn when the bill may already be in, then publish.
  const post = async () => {
    const saved = await save();
    if (!saved) return;
    const already = saved.alreadyInvoiced ?? [];
    const ok = await confirmDialog(
      already.length > 0
        ? {
            title: "Already invoiced?",
            message: `${already.map((i) => `${i.invoiceNumber || "A bill"} from ${saved.vendorName} dated ${dateLabel(i.invoiceDate)} (${formatMoney(i.amount, saved.currency)})`).join("; ")} ${already.length === 1 ? "is" : "are"} already in ScanTrix on this expense account. Accrue anyway?`,
            confirmLabel: "Post anyway",
            cancelLabel: "Keep as draft",
          }
        : {
            title: "Post this accrual?",
            message: `Two journals will be posted to ${provider.name} now: the accrual on ${dateLabel(saved.accrualDate)} (debit the expense account, credit accrued liabilities) and its reversal on ${dateLabel(saved.reversalDate)}.`,
            confirmLabel: "Post accrual",
          },
    );
    if (ok) await simple("publish", saved._id);
  };

  const archive = async (a: PrepaymentDto) => {
    if (a.status === "active") {
      const ok = await confirmDialog({
        title: "Archive this accrual?",
        message: `Its ${a.postedCount} posted journal${a.postedCount === 1 ? "" : "s"} will be removed from ${provider.name} (deleted, or voided where ${provider.name} doesn't allow deleting) — the accrual first, then its reversal.`,
        confirmLabel: "Archive and remove journals",
        tone: "destructive",
      });
      if (!ok) return;
    }
    const result = await simple("archive", a._id);
    if (result && !result.posting) showToast("Accrual archived.", "success");
  };

  const writeOff = async (a: PrepaymentDto) => {
    const ok = await confirmDialog({
      title: "Write off this accrual?",
      message: `No bill came. Nothing is posted: the reversal already took the ${formatMoney(a.estimate ?? 0, a.currency)} back out. You can reopen it later.`,
      confirmLabel: "Write off",
    });
    if (ok) await simple("writeOff", a._id);
  };

  const match = async (a: PrepaymentDto, invoiceId: string, max: number) => {
    const pick = picks[invoiceId] ?? { amount: max.toFixed(2), final: true };
    const t = pick.amount.trim();
    if (!/^\d+(\.\d{0,2})?$/.test(t) || !(Number(t) > 0) || Math.round(Number(t) * 100) > Math.round(max * 100)) {
      return setError(`The amount must be more than 0 and at most ${formatMoney(max, a.currency)}.`);
    }
    const amount = Math.round(Number(t) * 100) === Math.round(max * 100) ? undefined : Number(t);
    await run(`match:${invoiceId}`, async () => call(await dispatch(matchAccrual({ id: a._id, invoiceId, amount, final: pick.final }))));
  };

  const working = !!busy || !!p?.posting;
  const notPosted = p ? p.entries.filter((e) => e.status !== "posted" && e.status !== "removed").length : 0;
  const archiveUnfinished = !!p?.entries.some((e) => e.status === "removed");

  // The two journals: from the form while editing, else as saved (with their status and links).
  const amountShown = editing ? Number(form.amount) || 0 : (p?.estimate ?? 0);
  const pnlName = (editing ? nameOf(form.pnlAccountId) : null) ?? p?.pnlAccountName ?? "—";
  const liabilityName = editing && !form.balanceAccountId ? "Accrued liabilities (company default)" : ((editing ? nameOf(form.balanceAccountId) : null) ?? p?.balanceAccountName ?? "—");
  const journals = [
    { seq: 1, label: "Accrual", date: editing ? form.accrualDate : p?.accrualDate, debit: pnlName, credit: liabilityName, entry: p?.entries[0] },
    { seq: 2, label: "Reversal", date: editing ? form.reversalDate : p?.reversalDate, debit: liabilityName, credit: pnlName, entry: p?.entries[1] },
  ];
  const journalColumns: DataTableColumn<(typeof journals)[number]>[] = [
    { key: "label", header: "Journal", width: "100px", render: (j) => <span className="font-semibold">{j.label}</span> },
    { key: "date", header: "Date", width: "120px", render: (j) => dateLabel(j.date) },
    { key: "debit", header: "Debit", width: "180px", render: (j) => <span className="block truncate">{j.debit}</span> },
    { key: "credit", header: "Credit", width: "180px", render: (j) => <span className="block truncate">{j.credit}</span> },
    { key: "amount", header: "Amount", width: "110px", align: "right", render: () => formatMoney(amountShown, p?.currency) },
    {
      key: "status",
      header: "Status",
      width: "170px",
      render: (j) =>
        p && j.entry && !(editing && dirty) ? (
          <JournalCell entry={j.entry as PrepaymentEntryDto} prepayment={p} />
        ) : (
          <span className="text-content-secondary">Posts on publish</span>
        ),
    },
  ];

  const settled = !!p?.closedAs;
  const matchable = p?.status === "active" && (p.accrualStatus === "open" || p.accrualStatus === "reversed");
  // As the backend: flagged, or partly matched once the reversal month is over (the rest may never be billed).
  const writeOffable = !!p && (p.flagged || (p.accrualStatus === "reversed" && (p.matches?.length ?? 0) > 0 && (p.reversalDate ?? "9999").slice(0, 7) < localToday().slice(0, 7)));

  return (
    <Modal
      open
      onClose={onClose}
      title={!p ? "New accrual" : p.status === "review" ? "Review accrual" : "Accrual"}
      widthClassName="max-w-4xl"
      footer={
        <div className="flex w-full flex-wrap justify-end gap-[var(--space-sm)]">
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
          {canPost && p && (p.status === "review" || p.status === "active") && (
            <Button variant="outline" size="sm" onClick={() => archive(p)} disabled={working} loading={busy === "archive"}>
              Archive
            </Button>
          )}
          {canPost && p?.status === "archived" && (
            <Button size="sm" onClick={async () => (await simple("unarchive", p._id)) && showToast("Moved back to drafts.", "success")} disabled={working} loading={busy === "unarchive"}>
              Restore to draft
            </Button>
          )}
          {canPost && p && (p.flagged || p.accrualStatus === "written_off") && (
            <Button variant="outline" size="sm" onClick={() => onReaccrue(p)} disabled={working}>
              Re-accrue
            </Button>
          )}
          {canPost && p && writeOffable && (
            <Button variant="outline" size="sm" onClick={() => writeOff(p)} disabled={working} loading={busy === "writeOff"}>
              Write off
            </Button>
          )}
          {canPost && p?.status === "active" && settled && (
            <Button variant="outline" size="sm" onClick={() => simple("reopen", p._id)} disabled={working} loading={busy === "reopen"}>
              Reopen
            </Button>
          )}
          {editing && dirty && (
            <Button variant="outline" size="sm" onClick={save} disabled={working} loading={busy === "save"}>
              {p ? "Save changes" : "Save draft"}
            </Button>
          )}
          {editing && (
            <Button size="sm" onClick={post} disabled={working} loading={busy === "publish"}>
              Post accrual
            </Button>
          )}
          {canPost && p?.status === "active" && !p.posting && notPosted > 0 && !archiveUnfinished && (
            <Button size="sm" onClick={() => simple("retry", p._id)} disabled={working} loading={busy === "retry"}>
              Retry {notPosted} not posted
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-[var(--space-md)]">
        {p && (
          <div className="flex flex-wrap items-start justify-between gap-[var(--space-sm)]">
            <div className="min-w-0">
              <p className="text-h3 font-bold text-content-primary">{p.description || "Accrual"}</p>
              <p className="text-body-sm text-content-secondary">
                {p.vendorName ?? "—"} · {formatMoney(p.estimate ?? 0, p.currency)}
                {p.recurring ? " · repeats monthly" : ""}
              </p>
            </div>
            {p.accrualStatus && <AccrualStatusBadge status={p.accrualStatus} flagged={p.flagged} />}
          </div>
        )}

        {p?.posting && (
          <p className={`${NOTE_CLASS} flex items-center gap-[var(--space-sm)]`}>
            <Spinner size="sm" />
            {p.postingJob === "archive"
              ? `Removing journals from ${provider.name}… ${p.entries.filter((e) => e.status === "removed").length} of ${p.entries.filter((e) => e.status === "posted" || e.status === "removed").length} done.`
              : `Posting the accrual and its reversal to ${provider.name}… ${p.postedCount} of 2 done.`}
          </p>
        )}
        {(error || (p && !p.posting && p.lastError)) && <p className={ERROR_NOTE_CLASS}>{error || p?.lastError}</p>}
        {p?.status === "review" && (p.alreadyInvoiced?.length ?? 0) > 0 && (
          <p className={`${NOTE_CLASS} !border-warning/40 !bg-warning/10 !text-content-primary`}>
            Already in ScanTrix from this vendor this month:{" "}
            {p.alreadyInvoiced!.map((i, n) => (
              <span key={i.invoiceId}>
                {n > 0 && ", "}
                <Link href={`/invoices/${i.invoiceId}`} className="font-semibold hover:underline">
                  {i.invoiceNumber || "a bill"}
                </Link>{" "}
                ({dateLabel(i.invoiceDate)}, {formatMoney(i.amount, p.currency)})
              </span>
            ))}
            . The expense may already be booked.
          </p>
        )}

        {editing ? (
          <div className="grid grid-cols-1 gap-[var(--space-md)] sm:grid-cols-2">
            <SelectField label="Vendor" value={form.vendorId} onChange={(v) => set("vendorId", v)} options={vendorOptions} placeholder="Select a vendor…" disabled={working} />
            <TextField label="Description" value={form.description} onChange={(v) => set("description", v)} placeholder="e.g. Legal work November" disabled={working} />
            <SelectField label="Expense account (debited)" value={form.pnlAccountId} onChange={(v) => set("pnlAccountId", v)} options={pnlAccounts} disabled={working} />
            <div>
              <SelectField
                label="Accrued liabilities (credited)"
                value={form.balanceAccountId}
                onChange={(v) => set("balanceAccountId", v)}
                options={[{ value: "", label: "Company default (Settings)" }, ...liabilities]}
                disabled={working}
              />
              {loaded && liabilities.length === 0 && (
                <div className="mt-[var(--space-xs)]">
                  <CreateAccountRow
                    use="liability"
                    onCreated={async (id) => {
                      reload();
                      if (id) set("balanceAccountId", id);
                    }}
                  />
                </div>
              )}
            </div>
            <TextField label={`Estimate${p?.currency ? ` (${p.currency})` : ""}`} type="number" value={form.amount} onChange={(v) => set("amount", v)} disabled={working} hint="Before tax, in the home currency." />
            <label className="flex items-center gap-[var(--space-sm)] self-center text-body-sm font-semibold text-content-primary">
              <input type="checkbox" checked={form.recurring} onChange={(e) => set("recurring", e.target.checked)} disabled={working} className="h-4 w-4" />
              Repeat monthly (posting makes next month&apos;s draft)
            </label>
            <TextField label="Accrual date" type="date" value={form.accrualDate} onChange={(v) => set("accrualDate", v)} disabled={working} hint="Usually the month-end the expense belongs to." />
            <TextField label="Reversal date" type="date" value={form.reversalDate} onChange={(v) => set("reversalDate", v)} disabled={working} hint="In a later month — usually the next day." />
          </div>
        ) : (
          p && (
            <div className="rounded-md border border-border px-[var(--space-md)]">
              <ModalDefinitionRow label="Vendor">{p.vendorName ?? "—"}</ModalDefinitionRow>
              <ModalDefinitionRow label="Accrued → reverses">
                {dateLabel(p.accrualDate)} → {dateLabel(p.reversalDate)}
              </ModalDefinitionRow>
              <ModalDefinitionRow label="Expense account">{p.pnlAccountName ?? p.pnlAccountId ?? "—"}</ModalDefinitionRow>
              <ModalDefinitionRow label="Accrued liabilities">{p.balanceAccountName ?? p.balanceAccountId ?? "—"}</ModalDefinitionRow>
              <ModalDefinitionRow label="Estimate">{formatMoney(p.estimate ?? 0, p.currency)}</ModalDefinitionRow>
              <ModalDefinitionRow label="Actual">{accrualActualLabel(p)}</ModalDefinitionRow>
              <ModalDefinitionRow label="Variance">{varianceLabel(p.variance, p.currency)}</ModalDefinitionRow>
            </div>
          )
        )}

        <div className="flex flex-col gap-[var(--space-sm)]">
          <p className={SECTION_TITLE_CLASS}>Journals</p>
          <DataTable columns={journalColumns} rows={journals} getRowKey={(j) => String(j.seq)} />
        </div>

        {/* The vendor's uploads not posted yet: a bill matches once it's posted (feedback 2026-12-19). */}
        {matchable && (p?.awaitingPost?.length ?? 0) > 0 && (
          <p className={`${NOTE_CLASS} !border-warning/40 !bg-warning/10 !text-content-primary`}>
            Scanned from this vendor, not posted yet:{" "}
            {p!.awaitingPost!.map((i, n) => (
              <span key={i.invoiceId}>
                {n > 0 && ", "}
                <Link href={`/invoices/${i.invoiceId}/review`} className="font-semibold hover:underline">
                  {i.invoiceNumber || "a bill"}
                </Link>{" "}
                ({dateLabel(i.invoiceDate)}, {formatMoney(i.amount, p!.currency)})
              </span>
            ))}
            . Post it, then match it here.
          </p>
        )}

        {p && p.status !== "review" && ((p.matches?.length ?? 0) > 0 || (matchable && canPost && (p.candidates?.length ?? 0) > 0)) && (
          <div className="flex flex-col gap-[var(--space-sm)]">
            <p className={SECTION_TITLE_CLASS}>Matched bills</p>
            {(p.matches ?? []).length === 0 && <p className="text-caption text-content-secondary">None yet.</p>}
            {(p.matches ?? []).map((m) => (
              <div key={m.invoiceId} className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] rounded-md border border-border p-[var(--space-sm)] text-body-sm">
                <span>
                  <Link href={`/invoices/${m.invoiceId}`} className="font-semibold text-accent hover:underline">
                    {m.invoiceNumber || "Bill"}
                  </Link>{" "}
                  · {dateLabel(m.invoiceDate)} · {formatMoney(m.amount, p.currency)}
                </span>
                {canPost && p.status === "active" && (
                  <Button variant="outline" size="sm" onClick={() => run(`unmatch:${m.invoiceId}`, async () => call(await dispatch(unmatchAccrual({ id: p._id, invoiceId: m.invoiceId }))))} disabled={working} loading={busy === `unmatch:${m.invoiceId}`}>
                    Unmatch
                  </Button>
                )}
              </div>
            ))}
            {matchable && canPost && (p.candidates?.length ?? 0) > 0 && (
              <>
                <p className={`${SECTION_TITLE_CLASS} mt-[var(--space-sm)]`}>Bills that may settle it</p>
                {p.candidates!.map((c) => {
                  const pick = picks[c.invoiceId] ?? { amount: c.amount.toFixed(2), final: true };
                  const setPick = (next: Partial<typeof pick>) => setPicks((all) => ({ ...all, [c.invoiceId]: { ...pick, ...next } }));
                  return (
                    <div key={c.invoiceId} className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] rounded-md border border-border p-[var(--space-sm)] text-body-sm">
                      <span className="flex flex-wrap items-center gap-[var(--space-xs)]">
                        <Link href={`/invoices/${c.invoiceId}`} className="font-semibold text-accent hover:underline">
                          {c.invoiceNumber || "Bill"}
                        </Link>
                        · {dateLabel(c.invoiceDate)} · {formatMoney(c.amount, p.currency)}
                        {c.suggested && <Badge variant="success">Suggested</Badge>}
                      </span>
                      <span className="flex flex-wrap items-center gap-[var(--space-sm)]">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`Amount of ${c.invoiceNumber || "this bill"} that settles this accrual`}
                          value={pick.amount}
                          onChange={(e) => setPick({ amount: e.target.value })}
                          disabled={working}
                          className="h-8 w-[110px] rounded-md border border-border bg-page px-2 text-right text-body-sm text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40"
                        />
                        <label className="flex items-center gap-1 text-caption text-content-secondary">
                          <input type="checkbox" checked={pick.final} onChange={(e) => setPick({ final: e.target.checked })} disabled={working} />
                          Settles it
                        </label>
                        <Button size="sm" onClick={() => match(p, c.invoiceId, c.amount)} disabled={working} loading={busy === `match:${c.invoiceId}`}>
                          Match
                        </Button>
                      </span>
                    </div>
                  );
                })}
                <p className="text-caption text-content-secondary">Untick &ldquo;Settles it&rdquo; for a partial bill (more to come). Matching posts nothing — the bill posts as usual.</p>
              </>
            )}
          </div>
        )}

        <p className={NOTE_CLASS}>
          Posting sends both journals to {provider.name} at once, without tax: the accrual debits the expense account and credits accrued liabilities on
          the accrual date, and the reversal undoes it on the reversal date, so the real bill lands in the next month without doubling the expense.
        </p>
      </div>
    </Modal>
  );
}
