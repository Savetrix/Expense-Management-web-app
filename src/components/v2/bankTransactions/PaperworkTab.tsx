"use client";

import { FileText, Paperclip, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { showToast } from "@/lib/dialogManager";
import { formatPlainDate } from "@/lib/plainDate";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoices, scanInvoice } from "@/store/invoice/invoiceApi";

import { formatAmount } from "./format";
import { fetchPaperwork, openAttachment, uploadReceipt, type PaperworkRequestDto } from "./paperworkClient";

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif";
const day = (iso: string) => formatPlainDate(iso.slice(0, 10), { day: "numeric", month: "short", year: "numeric" });

/**
 * Bank Transactions → Paperwork requests: every request (who asked, who it's
 * for, which lines, open or done, when it was sent). The invoice or receipt is
 * uploaded against each line here, by the person asked or by anyone who may
 * code the company's lines (the same rule the upload route applies); the file
 * attaches to the bank line. A line also counts as done once it is handled on
 * Transactions (no longer in To review), and a request is done (and leaves the
 * open list, until "Show done" is ticked) once every line is. `onUploaded`
 * lets the page refresh its bank lines, so Transactions shows the new
 * attachment without a reload.
 *
 * The same file then goes to the Invoices list (Saurabh, 19 Dec) exactly as if
 * it was dropped on "Drag & drop your invoices": the same scanInvoice upload,
 * so it is scanned and, where Autopilot posts, posted. The bank line stays in
 * To review, where the new bill is suggested as its match; matching it (not
 * posting the line as an expense) keeps the cost from being booked twice.
 */
export function PaperworkTab({ onChanged, onUploaded }: { onChanged?: (openCount: number) => void; onUploaded?: () => void }) {
  const dispatch = useAppDispatch();
  const qbConnectionId = useAppSelector((s) => s.quickBooks.qbConnectionId);
  const [data, setData] = useState<{ me: string; canRequest: boolean; requests: PaperworkRequestDto[] } | null>(null);
  const [error, setError] = useState("");
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [show, setShow] = useState<"open" | "all">("open");
  const fileInput = useRef<HTMLInputElement>(null);
  const target = useRef<{ requestId: string; lineId: string } | null>(null);

  const load = useCallback(async () => {
    if (!qbConnectionId) return;
    try {
      const next = await fetchPaperwork(qbConnectionId);
      setData(next);
      setError("");
      onChanged?.(next.requests.filter((r) => r.status === "open").length);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [qbConnectionId, onChanged]);

  useEffect(() => {
    // Loaded once on open; load() also runs after each upload.
    let cancelled = false;
    if (qbConnectionId) {
      fetchPaperwork(qbConnectionId).then(
        (next) => {
          if (cancelled) return;
          setData(next);
          onChanged?.(next.requests.filter((r) => r.status === "open").length);
        },
        (e: Error) => !cancelled && setError(e.message),
      );
    }
    return () => {
      cancelled = true;
    };
  }, [qbConnectionId, onChanged]);

  const pick = (requestId: string, lineId: string) => {
    target.current = { requestId, lineId };
    fileInput.current?.click();
  };
  const upload = async (file: File | undefined) => {
    const t = target.current;
    if (!file || !t || !qbConnectionId) return;
    setBusyLine(t.lineId);
    try {
      const out = await uploadReceipt(qbConnectionId, t.requestId, t.lineId, file);
      onUploaded?.();
      await load();
      // Then into Invoices, the drop box's way. The line keeps the file even if this fails.
      const scanned = await dispatch(scanInvoice({ files: [file], qbId: qbConnectionId }));
      const failed = scanInvoice.fulfilled.match(scanned) ? (scanned.payload as { data?: { failed?: unknown[] } })?.data?.failed?.length : 1;
      const last = out.status === "done" ? " That was the last one: the request is done." : "";
      if (failed) {
        const why = scanInvoice.rejected.match(scanned) && typeof scanned.payload === "string" ? ` (${scanned.payload})` : "";
        showToast(`Attached to the bank line, but it couldn't be added to Invoices${why}. Upload it there to scan it.${last}`, "error");
      } else {
        showToast(`Attached to the bank line and added to Invoices for scanning.${last}`, "success");
        setTimeout(() => void dispatch(getInvoices({ background: true })), 1500);
      }
    } catch (e) {
      showToast((e as Error).message, "error");
    } finally {
      setBusyLine(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const open = (lineId: string, fileId: string) => {
    if (qbConnectionId) openAttachment(qbConnectionId, lineId, fileId).catch((e: Error) => showToast(e.message, "error"));
  };

  if (error) return <p className="text-body-sm text-status-error-text">{error}</p>;
  if (!data) return <Spinner />;
  const requests = data.requests.filter((r) => show === "all" || r.status === "open");

  return (
    <div className="flex flex-col gap-[var(--space-md)]">
      <input ref={fileInput} type="file" accept={ACCEPT} className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
      <div className="flex items-center justify-between gap-[var(--space-sm)]">
        <p className="text-body-sm text-content-secondary">Receipts asked for bank lines that have no bill or receipt yet. Pick lines on Transactions, then &ldquo;Request paperwork&rdquo;.</p>
        <label className="flex shrink-0 items-center gap-[var(--space-xs)] text-caption font-semibold text-content-primary">
          <input type="checkbox" checked={show === "all"} onChange={(e) => setShow(e.target.checked ? "all" : "open")} />
          Show done
        </label>
      </div>
      {requests.length === 0 ? (
        <EmptyState icon={<FileText size={24} />} title={show === "open" ? "No open requests" : "No requests yet"} description="When someone asks for receipts, the request shows here." />
      ) : (
        requests.map((r) => {
          const mine = r.assignee.userId === data.me;
          // The upload route lets the person asked, or anyone who may code lines, attach the file.
          const canUpload = r.status === "open" && (mine || data.canRequest);
          const waiting = r.lines.filter((l) => !l.done).length;
          return (
            <section key={r.id} className="rounded-md border border-border bg-surface p-[var(--space-md)]">
              <div className="flex flex-wrap items-start justify-between gap-[var(--space-sm)]">
                <div className="min-w-0">
                  <p className="text-body-sm font-bold text-content-primary">
                    {r.requestedBy.name} asked {mine ? "you" : r.assignee.name} for {r.lines.length} receipt{r.lines.length === 1 ? "" : "s"}
                  </p>
                  <p className="text-caption text-content-secondary">
                    Sent {day(r.createdAt)}
                    {r.emailed === true ? " · emailed" : r.emailed === false ? " · the email didn't go out" : ""}
                    {r.status === "done" && r.doneAt ? ` · done ${day(r.doneAt)}` : r.status === "open" ? ` · ${waiting} still to upload` : ""}
                  </p>
                  {r.note && <p className="mt-[var(--space-xs)] text-caption text-content-primary">&ldquo;{r.note}&rdquo;</p>}
                </div>
                <Badge variant={r.status === "done" ? "success" : "warning"}>{r.status === "done" ? "Done" : "Open"}</Badge>
              </div>
              <ul className="mt-[var(--space-sm)] divide-y divide-border rounded-md border border-border">
                {r.lines.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] px-[var(--space-sm)] py-[var(--space-xs)] text-caption">
                    <span className="min-w-0 truncate">
                      {l.date} · {l.description} · <span className="font-semibold">{formatAmount(l.amount)}</span>
                      {l.currency ? ` ${l.currency}` : ""}
                    </span>
                    <span className="flex shrink-0 items-center gap-[var(--space-xs)]">
                      {l.attachments.map((a) => (
                        <button key={a.id} type="button" onClick={() => open(l.id, a.id)} className="inline-flex items-center gap-1 text-accent hover:underline" title={`Open ${a.name}`}>
                          <Paperclip size={13} strokeWidth={2.25} />
                          <span className="max-w-[10rem] truncate">{a.name}</span>
                        </button>
                      ))}
                      {l.handled && <span className="text-content-muted" title="Handled on Transactions, so no receipt is needed">Handled</span>}
                      {!l.done && canUpload && (
                        <Button size="sm" loading={busyLine === l.id} disabled={busyLine !== null} onClick={() => pick(r.id, l.id)} title="Upload the invoice or receipt for this line. It attaches to the bank transaction.">
                          {busyLine !== l.id && <Upload size={14} strokeWidth={2.25} />}
                          Upload invoice
                        </Button>
                      )}
                      {!l.done && !canUpload && <span className="text-content-muted">Waiting</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
