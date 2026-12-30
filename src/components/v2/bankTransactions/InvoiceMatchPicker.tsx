"use client";

// Money in → the customer's open invoices → tick one or more → Match (Saurabh, 23 Dec,
// copying QuickBooks): one payment from one customer, linked to every ticked invoice.
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/v2/ui";
import { confirmDialog } from "@/lib/dialogManager";
import type { CustomerDto } from "@/store/bankFeeds/bankFeedsApi";

import { formatAmount } from "./format";
import { customerInvoicesFor, customerOf, dialogCandidates, invoiceMatchCheck, isExactAmount, isPartPaid } from "./matching";
import type { BankTransaction, InvoiceCandidate } from "./types";

interface InvoiceMatchPickerProps {
  txn: BankTransaction;
  invoices: InvoiceCandidate[];
  closed: ReadonlySet<string>;
  customers: CustomerDto[];
  /** The bank account's currency: an invoice in another currency can't be paid from it. */
  bankCurrency: string | null;
  providerName: string;
  onMatch: (ref: string) => void;
}

const withCurrency = (n: number | null, currency: string | null | undefined) => `${formatAmount(n)}${currency ? ` ${currency.toUpperCase()}` : ""}`;

export function InvoiceMatchPicker({ txn, invoices, closed, customers, bankCurrency, providerName, onMatch }: InvoiceMatchPickerProps) {
  const [ticked, setTicked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const byId = useMemo(() => new Map(invoices.map((c) => [c.id, c])), [invoices]);
  const tickedRows = ticked.flatMap((id) => byId.get(id) ?? []);
  // The line's customer, else the customer of the first invoice ticked: one customer per payment.
  const customerId = txn.customerId || (tickedRows[0] ? customerOf(tickedRows[0]) : undefined);
  const customerName = customers.find((c) => c.id === customerId)?.name ?? invoices.find((c) => c.kind === "invoice" && customerOf(c) === customerId)?.vendor;
  const q = search.trim().toLowerCase();
  const mine = customerId ? customerInvoicesFor({ ...txn, customerId }, invoices, closed) : [];
  const list = !customerId ? dialogCandidates(txn, invoices, closed, search) : q ? mine.filter((c) => `${c.vendor} ${c.number}`.toLowerCase().includes(q)) : mine;
  const check = invoiceMatchCheck(txn, tickedRows, bankCurrency);
  const otherCurrency = (c: InvoiceCandidate) => Boolean(bankCurrency && c.currency && c.currency.toUpperCase() !== bankCurrency.toUpperCase());

  const match = async () => {
    if (!check.canMatch || !check.ref) return;
    if (check.partPayment) {
      const inv = tickedRows[0];
      const ok = await confirmDialog({
        title: "The amounts are different",
        message: `This line is ${formatAmount(check.bank)}, and invoice ${inv.number ? `#${inv.number} ` : ""}has ${formatAmount(check.selected)} still owed. Record ${formatAmount(check.bank)} as a part payment in ${providerName}?`,
        confirmLabel: "Record part payment",
      });
      if (!ok) return;
    }
    onMatch(check.ref);
  };

  return (
    <div className="flex flex-col gap-[var(--space-sm)]">
      {customerId ? (
        <p className="text-body-sm text-content-secondary">
          Open invoices from <span className="font-semibold text-content-primary">{(customerName ?? "this customer").replace(/\.$/, "")}</span>. Tick the ones this payment is for.
        </p>
      ) : (
        <p className="text-body-sm text-content-secondary">Pick the customer in Vendor / Customer, or tick an invoice below.</p>
      )}
      <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder={customerId ? "Search by number…" : "Search by customer or number…"} widthClassName="w-full lg:w-full" />
      <ul className="max-h-60 overflow-y-auto rounded-md border border-border">
        {list.length === 0 && (
          <li className="p-[var(--space-sm)] text-body-sm text-content-secondary">
            {!invoices.some((c) => c.kind === "invoice")
              ? `No open customer invoices came from ${providerName}. If the company needs reconnecting, reconnect it, then try again.`
              : customerId && !search.trim()
              ? `No open invoices for this customer. Create the invoice in ${providerName} first, then match it here.`
              : search.trim()
                ? "No invoices match."
                : "No open invoice with a near amount and date. Pick the customer, or search by name or number."}
          </li>
        )}
        {list.slice(0, 50).map((c) => {
          const off = otherCurrency(c);
          const on = ticked.includes(c.id);
          return (
            <li key={c.id} className="border-b border-border last:border-b-0">
              <label className={`flex min-h-11 items-center gap-[var(--space-sm)] p-[var(--space-sm)] ${off ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-alt"}`}>
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={on}
                  disabled={off}
                  onChange={() => setTicked((prev) => (on ? prev.filter((id) => id !== c.id) : [...prev, c.id]))}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body-sm font-semibold text-content-primary">
                    {c.vendor} {c.number && `· ${c.number}`}
                  </span>
                  <span className="block text-caption text-content-secondary">
                    {c.date || "No date"} · {withCurrency(c.total, c.currency)}
                    {isPartPaid(c) && ` left of ${formatAmount(c.fullTotal ?? null)}`}
                    {off && ` · can't be paid from a ${bankCurrency} account`}
                  </span>
                </span>
                {isExactAmount(txn, c) && !off && <Badge variant="success">Same amount</Badge>}
              </label>
            </li>
          );
        })}
      </ul>
      <dl className="grid grid-cols-3 gap-[var(--space-sm)] rounded-md border border-border bg-surface-alt p-[var(--space-sm)] text-body-sm">
        <div className="min-w-0 break-words">
          <dt className="text-caption text-content-secondary">Bank amount</dt>
          <dd className="font-semibold tabular-nums text-content-primary">{withCurrency(check.bank, bankCurrency)}</dd>
        </div>
        <div className="min-w-0 break-words">
          <dt className="text-caption text-content-secondary">Selected</dt>
          <dd className="font-semibold tabular-nums text-content-primary">{withCurrency(check.selected, bankCurrency)}</dd>
        </div>
        <div className="min-w-0 break-words">
          <dt className="text-caption text-content-secondary">Difference</dt>
          <dd className={`font-semibold tabular-nums ${check.difference === 0 ? "text-status-success-text" : "text-content-primary"}`}>{withCurrency(check.difference, bankCurrency)}</dd>
        </div>
      </dl>
      {ticked.length > 0 && check.reason && <p className="text-body-sm text-status-danger-text">{check.reason}</p>}
      <div>
        <Button size="sm" disabled={!check.canMatch} title={check.reason ?? `Records one payment in ${providerName} against the ticked invoice${ticked.length === 1 ? "" : "s"}`} onClick={() => void match()}>
          {check.partPayment ? "Record part payment" : "Match"}
        </Button>
      </div>
    </div>
  );
}
