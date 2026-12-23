"use client";

import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Modal, TextInput } from "@/components/v2/ui";
import { authFetch } from "@/lib/authFetch";
import { showToast } from "@/lib/dialogManager";
import { useAppSelector } from "@/store/hooks";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "Email list" (#6): ScanTrix emails the invoices on screen to one address. The bank screen reuses it for its lines (#4, 21 Dec). */
export function EmailInvoiceListModal({
  invoiceIds,
  onClose,
  endpoint = "/api/invoices/email-list",
  idsField = "invoiceIds",
  noun = "invoice",
}: {
  invoiceIds: string[];
  onClose: () => void;
  endpoint?: string;
  idsField?: string;
  noun?: string;
}) {
  const qbConnectionId = useAppSelector((s) => s.quickBooks.qbConnectionId);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = EMAIL_RE.test(to.trim());
  const count = invoiceIds.length;

  const send = async () => {
    if (!qbConnectionId || !valid) return;
    setBusy(true);
    setError("");
    try {
      const res = await authFetch(endpoint, {
        method: "POST",
        headers: { "X-QB-Id": qbConnectionId, "Content-Type": "application/json" },
        body: JSON.stringify({ to: to.trim(), [idsField]: invoiceIds, note }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "The email couldn't be sent just now. Try again.");
      const sent = body?.sent ?? Math.min(count, 500);
      showToast(`Sent ${sent} ${noun}${sent === 1 ? "" : "s"} to ${to.trim()}.`, "success");
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Email ${noun} list`}
      footer={
        <div className="flex justify-end gap-[var(--space-sm)]">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} disabled={busy || !valid}>
            {busy ? "Sending…" : "Send"}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-[var(--space-md)]">
        <p className="text-body-sm text-content-secondary">
          {count} {noun}
          {count === 1 ? "" : "s"} will be sent{count > 500 ? " (the first 500)" : ""}.
        </p>
        <TextInput
          label="To"
          name="email-list-to"
          type="email"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="name@company.com"
          disabled={busy}
          autoFocus
        />
        <label className="flex flex-col gap-[var(--space-xs)] text-body-sm font-semibold text-content-primary">
          Note (optional)
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={3}
            disabled={busy}
            className="rounded-md border border-border bg-page px-[var(--space-sm)] py-[var(--space-xs)] text-body-sm font-normal text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        </label>
        {error && <p className="text-body-sm text-status-danger-text">{error}</p>}
      </div>
    </Modal>
  );
}
