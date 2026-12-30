"use client";

import { AlertTriangle, ArrowLeftRight, CheckCircle2, Download, ExternalLink, EyeOff, FileQuestion, Landmark, Mail, Paperclip, Plus, Send, Undo2 } from "lucide-react";
import { EmailInvoiceListModal } from "@/components/v2/invoices/EmailInvoiceListModal";
import { bankExportRows, toCsv, toXlsx } from "@/lib/bankFeeds/export";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { AddGlAccountModalV2 } from "@/components/v2/glTaxCode/AddGlAccountModalV2";
import { AiSign, CreatableCombobox, DataTable, RoleInfoBanner, SearchInput, SelectDropdown, Tabs } from "@/components/v2/ui";
import type { DataTableColumn } from "@/components/v2/ui";
import { AddVendorModalV2 } from "@/components/v2/vendors/AddVendorModalV2";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { taxCodeId, taxCodeLabel } from "@/lib/quickbooks/taxCode";

import { ConfidenceLabel } from "@/components/v2/suggestions/ConfidenceLabel";

import { codingFor, isSuggestedField, isSureLine, picksFor, surePatch, type Lookups } from "./coding";
import { aiFillReport, lineNote, ownerPrefill, prefillFor, shareholderAccountIn, shownCoding, vendorNameKey, type Prefill } from "./lineCoding";
import type { TransferPair } from "./transferPairs";
import type { AutoClassification } from "@/lib/suggestions/match";
import type { FeaturesDto } from "@/store/bankFeeds/bankFeedsApi";
import { formatAmount } from "./format";
import { canAddCustomer, customerNotice } from "./customerBox";
import { findStrongSuggestions, isLedgerBill, matchedInvoices, matchLabel, type StrongSuggestion } from "./matching";
import { LINE_COLUMN_WIDTH, LINE_TABLE_MIN_WIDTH, ROW_BTN, ROW_ICON_BTN, ROW_PRIMARY, SuggestedMatches } from "./SuggestedMatches";
import { STATUS_LABEL } from "./TransactionModal";
import type { CustomerDto, LedgerAccountDto, NamedAccountDto } from "@/store/bankFeeds/bankFeedsApi";
import { suggestedVendorName } from "@/lib/suggestions/similar";

import { bankLineGlChoices, lineCurrency, lineLedgerId, MATCH_OPTION, newVendorPatch, vendorFormDefaults } from "./glList";
import { openAttachment } from "./paperworkClient";
import { RequestPaperworkModal } from "./RequestPaperworkModal";
import { useAppSelector } from "@/store/hooks";

import { dateBounds, inDates, inTab, localToday, PERIOD_LABEL, TAB_LABEL, tabOf, type DatePeriod, type ListTab } from "./listView";
import type { BankAccount, BankTransaction, BankTxnStatus, CustomersStatus, InvoiceCandidate } from "./types";

// The bank lines, coded on the row: vendor, GL account and tax code are
// dropdowns in the line itself (pick one or add one), pre-filled when the payee
// was seen before, and Post / Match / Transfer / Exclude sit at the end of the
// line. The detail dialog (click the description) holds everything else.

interface TransactionsTabProps {
  /** The lines of the account picked on the cards above (accountFilter.ts), or every line. */
  txns: BankTransaction[];
  providerName: string;
  onImportFile: () => void;
  /** Absent for roles that can't connect a bank. */
  onConnect?: () => void;
  /** Opens the detail dialog; `focus` = which part to show first ("payBill": Accounts Payable was picked, so pick the bill it pays). */
  onOpen: (id: string, focus?: "match" | "transfer" | "payBill") => void;
  onUpdate: (id: string, patch: Partial<BankTransaction>) => void;
  invoices: InvoiceCandidate[];
  /** Bills that can't be matched any more (see closedBills). */
  closedBills?: ReadonlySet<string>;
  onBulkUpdate: (ids: string[], patch: Partial<BankTransaction>) => void;
  /** Posts lines: saves each as ready and sends it to QuickBooks/Xero when it can. */
  onPost: (items: { txn: BankTransaction; patch: Partial<BankTransaction> }[]) => void;
  /** Matches suggested lines (after its question); the parent posts a bill first when needed and sends the payments when it can. */
  onAcceptMatches: (picked: StrongSuggestion[]) => void;
  /** Lines being matched now, and why the last try failed, by line id. */
  matchingIds?: ReadonlySet<string>;
  matchErrors?: ReadonlyMap<string, string>;
  /** "Not this" on a line ScanTrix found already entered in QuickBooks/Xero. */
  onUnlinkFound?: (id: string) => void;
  lookups: Lookups;
  /** First load from the server still running. */
  loading?: boolean;
  /** The company's chart in QuickBooks/Xero, or why it isn't available. */
  ledger: { accounts: LedgerAccountDto[]; reason: string | null; error: string | null };
  /** Sends decided lines to QuickBooks/Xero. Absent for roles that can't post. */
  onSend?: (ids: string[]) => void;
  sendingIds: Set<string>;
  /** Connected bank accounts and imported-file names, with what they map to: which account (and currency) a line belongs to. */
  bankAccounts: BankAccount[];
  named: NamedAccountDto[];
  /** The company's home currency, the last fallback for a line's currency. */
  homeCurrency: string | null;
  /** Reads the chart of accounts again (an account someone expects is missing). */
  onRefreshAccounts?: () => void;
  /** A paperwork request was sent (the page refreshes its count). */
  onPaperworkRequested?: () => void;
  /** The company's Auto-classification setting and its 24 Nov feature switches. */
  mode: AutoClassification;
  features: FeaturesDto;
  /** Suggested transfers (transferPairs.ts), already filtered by the switch. */
  pairs: TransferPair[];
  onPostPair: (pair: TransferPair) => void;
  onRefusePair: (pair: TransferPair) => void;
  /** Why a ScanTrix bill can't be posted yet ("Bill waiting in ScanTrix"), or null when it can. */
  billWaiting?: (invoiceId: string) => string | null;
  /** Money in: the Payee box lists customers (#56, 21 Dec). */
  customers?: CustomerDto[];
  customersStatus?: CustomersStatus;
  onRetryCustomers?: () => void;
  onAddCustomer?: (name: string) => Promise<CustomerDto | null>;
  /** Step 4 (AI picks) runs for this company (#54). */
  aiPicksOn?: boolean;
}

/** Decided lines that go to QuickBooks/Xero. */
const SENDABLE: BankTxnStatus[] = ["ready", "matched", "transfer"];
export const isUnsent = (t: BankTransaction) => SENDABLE.includes(t.status) && t.postingStatus !== "posted";

/** Why sending isn't possible right now, in the user's words (null = it is). */
export function ledgerBlock(reason: string | null, error: string | null, providerName: string): string | null {
  if (!reason) return null;
  if (reason === "posting_not_configured") return `Sending lines to ${providerName} isn't switched on on this server yet. Post still saves each line as ready.`;
  if (reason === "scope") return `${providerName} hasn't allowed ScanTrix to post bank entries yet. Reconnect ${providerName} once (Integrations) to allow it.`;
  if (reason === "reconnect") return error || `Reconnect ${providerName} (Integrations) to send lines.`;
  if (reason === "permission") return error || `Your role can't send lines to ${providerName}.`;
  return error || `ScanTrix couldn't reach ${providerName} just now.`;
}

const DATE_CLASS =
  "h-8 rounded-md border border-border bg-surface px-[var(--space-sm)] text-caption font-semibold text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40";
/** The coding a Post would save: what the row shows, chosen or AI-filled (with what the person kept or changed, for the audit trail). */
function postPatch(t: BankTransaction, lookups: Lookups, prefill: Prefill | null = null): Partial<BankTransaction> | null {
  const c = shownCoding(t, prefill);
  if (!c.glAccountId) return null;
  const vendorName = c.vendorId ? lookups.vendorById.get(c.vendorId)?.displayName : undefined;
  const aiFill = aiFillReport(prefill, c);
  return { status: "ready", vendorId: c.vendorId, categoryId: c.glAccountId, taxCodeId: c.taxCodeId, payee: c.payee ?? vendorName ?? t.payee, ...(aiFill ? { aiFill } : {}) };
}

export function TransactionsTab({
  txns,
  providerName,
  onImportFile,
  onConnect,
  onOpen,
  onUpdate,
  invoices,
  closedBills,
  onBulkUpdate,
  onPost,
  onAcceptMatches,
  onUnlinkFound,
  lookups,
  loading = false,
  ledger,
  onSend,
  sendingIds,
  bankAccounts,
  named,
  homeCurrency,
  onRefreshAccounts,
  onPaperworkRequested,
  mode,
  features,
  pairs,
  onPostPair,
  onRefusePair,
  matchingIds = new Set(),
  matchErrors = new Map(),
  billWaiting,
  customers = [],
  customersStatus = { state: "ready" },
  onRetryCustomers,
  onAddCustomer,
  aiPicksOn = false,
}: TransactionsTabProps) {
  const [pickingVendor, setPickingVendor] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ListTab>("review");
  const [search, setSearch] = useState("");
  // QuickBooks-style periods, or Custom from–to dates; applies to every tab.
  const [period, setPeriod] = useState<DatePeriod>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const [adding, setAdding] = useState<{ txnId: string; kind: "vendor" | "gl"; name: string } | null>(null);
  const [requesting, setRequesting] = useState<BankTransaction[] | null>(null);
  const [emailing, setEmailing] = useState(false);
  const qbConnectionId = useAppSelector((st) => st.quickBooks.qbConnectionId);
  // The signed-in owner's own name on money in = an owner contribution (#56).
  const ownerName = useAppSelector((st) => {
    const conns = st.quickBooks.connections;
    const active = conns.length === 1 ? conns[0] : conns.find((c) => c._id === st.quickBooks.qbConnectionId);
    const u = st.auth.user?.data?.user;
    return active?.role?.toLowerCase() === "owner" && u ? `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() : null;
  });

  const vendorOptions = useMemo(() => lookups.vendors.map((v) => ({ id: v._id, label: v.displayName })), [lookups.vendors]);
  const customerOptions = useMemo(() => customers.map((c) => ({ id: c.id, label: c.name })), [customers]);
  const vendorGroup = useMemo(() => vendorOptions.map((o) => ({ id: `v:${o.id}`, label: o.label, group: "Vendors" })), [vendorOptions]);
  const customerGroup = useMemo(() => customerOptions.map((o) => ({ id: `c:${o.id}`, label: o.label, group: "Customers" })), [customerOptions]);
  const customerName = (id: string | undefined) => (id ? customers.find((c) => c.id === id)?.name : undefined);
  // The other side of the line's entry: the full chart of accounts without
  // Bank-type accounts or the line's own account (glList.ts).
  const ledgerNameById = useMemo(() => new Map(ledger.accounts.map((a) => [a.id, a.name])), [ledger.accounts]);
  const glChoicesFor = (t: BankTransaction) => bankLineGlChoices({ chart: ledger.accounts, backendGl: lookups.glAccounts, lineLedgerId: lineLedgerId(t, bankAccounts, named), moneyIn: t.amount > 0 });
  const glOptionsFor = (t: BankTransaction) => glChoicesFor(t).map(({ id, label }) => ({ id, label }));
  /** Picking a GL account; Accounts Payable means the line pays a bill, so the bill is picked instead (a bill payment, no new expense). */
  const setGl = (t: BankTransaction, id: string) => {
    const choice = id ? glChoicesFor(t).find((c) => c.id === id) : undefined;
    // "Match to an invoice", or Accounts Receivable on money in: the payment is matched to the invoice, not posted to A/R (23 Dec).
    if (id === MATCH_OPTION || (t.amount > 0 && choice?.kind === "receivable")) {
      onOpen(t.id, "match");
      return;
    }
    if (choice?.kind === "payable") {
      if (t.amount > 0) showToast("Money coming in can't pay a bill. Pick an income account.", "error");
      else onOpen(t.id, "payBill");
      return;
    }
    onUpdate(t.id, { categoryId: id || undefined });
  };
  const refreshAction = onRefreshAccounts ? { label: "Missing an account? Refresh the list", onClick: onRefreshAccounts } : undefined;
  const glName = (id: string | undefined) => (id ? (lookups.glById.get(id)?.name ?? ledgerNameById.get(id)) : undefined);
  const blocked = ledgerBlock(ledger.reason, ledger.error, providerName);
  const taxOptions = useMemo(() => lookups.taxCodes.map((t) => ({ id: taxCodeId(t), label: taxCodeLabel(t) })), [lookups.taxCodes]);
  const invoiceById = useMemo(() => new Map(invoices.map((i) => [i.id, i])), [invoices]);

  const bounds = dateBounds(period, { from, to }, localToday());
  // Every count and suggestion on the page follows the account cards and the date filter (#2, #34, 21 Dec):
  // with Wise CAD picked, the tabs, suggested matches, transfers and the "sure" group show Wise CAD only.
  const filtered = useMemo(
    () => txns.filter((t) => inDates(t.date, bounds)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txns, bounds?.from, bounds?.to],
  );
  const counts = useMemo(() => {
    const by = (tab: ListTab) => filtered.filter((t) => tabOf(t) === tab).length;
    return { all: filtered.length, review: by("review"), posted: by("posted"), matched: by("matched"), transfers: by("transfers") };
  }, [filtered]);
  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? filtered.filter((t) => `${t.description} ${t.accountName} ${t.payee ?? ""} ${t.merchantName ?? ""}`.toLowerCase().includes(q)) : filtered;
  }, [filtered, search]);
  const suggestions = useMemo(
    () => findStrongSuggestions(searched, invoices, closedBills).filter((s) => !dismissed.has(s.txn.id)),
    [searched, invoices, closedBills, dismissed],
  );
  const shownPairs = useMemo(() => {
    const ids = new Set(filtered.map((t) => t.id));
    return pairs.filter((p) => ids.has(p.out.id) || ids.has(p.in.id));
  }, [pairs, filtered]);

  const rows = useMemo(() => {
    // A line in Suggested matches is offered there only, never for Post below as well (Saurabh, 28 Dec). "Not this" brings it back.
    const matching = new Set(view === "review" ? suggestions.map((s) => s.txn.id) : []);
    return searched.filter((t) => inTab(t, view) && !matching.has(t.id)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [searched, view, suggestions]);
  // "ScanTrix is sure": lines to review it filled in, or would ("Suggest only"),
  // shown in their own section on top and not again below.
  const sureLines = useMemo(() => {
    if (view !== "review") return [];
    return rows.filter((t) => isSureLine(t, mode));
  }, [rows, view, mode]);
  // The best suggestion shown in the boxes of untouched lines, with an AI sign (24 Nov). A line in a suggested transfer isn't filled.
  const vendorIdByName = useMemo(() => new Map(lookups.vendors.map((v) => [vendorNameKey(v.displayName), v._id])), [lookups.vendors]);
  const paired = useMemo(() => new Set(pairs.flatMap((p) => [p.out.id, p.in.id])), [pairs]);
  const prefills = useMemo(() => {
    const ctx = {
      mode,
      enabled: features.aiPrefill,
      vendorTax: (id: string) => lookups.vendorById.get(id)?.taxCodeId,
      vendorIdByName: (name: string) => vendorIdByName.get(vendorNameKey(name)),
      reasonFor: (t: BankTransaction, gl: string) => picksFor(t, lookups, (id) => lookups.glById.get(id)?.name ?? ledgerNameById.get(id)).find((p) => p.pick.glAccountId === gl)?.reason,
    };
    const shareholderAccount = shareholderAccountIn(ledger.accounts);
    return new Map(
      rows
        .filter((t) => !paired.has(t.id))
        .map((t) => [t.id, prefillFor(t, ctx) ?? (features.aiPrefill ? ownerPrefill(t, { ownerName, shareholderAccount, touched: !!(t.categoryId || t.customerId || t.vendorId) }) : null)]),
    );
  }, [rows, paired, mode, features.aiPrefill, lookups, vendorIdByName, ledgerNameById, ledger.accounts, ownerName]);
  const prefillOf = (t: BankTransaction) => prefills.get(t.id) ?? null;
  const sureIds = useMemo(() => new Set(sureLines.map((t) => t.id)), [sureLines]);
  // One list: the lines ScanTrix picked first, lightly highlighted, then the rest (Saurabh, 13 Nov).
  const listRows = useMemo(() => (sureIds.size === 0 ? rows : [...sureLines, ...rows.filter((t) => !sureIds.has(t.id))]), [rows, sureIds, sureLines]);
  // Exports and the email hold every line on screen, the ones in Suggested matches included.
  const exportRows = useMemo(() => (view === "review" ? [...suggestions.map((s) => s.txn), ...listRows] : listRows), [view, suggestions, listRows]);

  if (txns.length === 0 && loading) {
    return (
      <div className="flex items-center justify-center gap-[var(--space-sm)] p-[var(--space-xl)] text-body-sm text-content-secondary">
        <Spinner size="sm" />
        Loading transactions…
      </div>
    );
  }

  if (txns.length === 0) {
    return (
      <div className="flex flex-col items-center pb-[var(--space-lg)]">
        <EmptyState
          icon={<Landmark size={28} strokeWidth={1.75} />}
          title="No transactions yet"
          description="Import a CSV file from your bank, or connect a bank with Plaid to bring in transactions."
        />
        <div className="flex flex-wrap justify-center gap-[var(--space-sm)]">
          <Button variant="outline" size="sm" onClick={onImportFile}>
            Import file
          </Button>
          {onConnect && (
            <Button variant="outline" size="sm" onClick={onConnect}>
              Connect a bank with Plaid
            </Button>
          )}
        </div>
      </div>
    );
  }

  // Post and Accept also send to QuickBooks/Xero (Saurabh, 11 Nov: "nothing in
  // between"), when sending works now; a match also needs its bill there.
  const sendsNow = Boolean(onSend) && !blocked;
  // One line already in the books goes straight through; several, or a bill to post first, are asked about once.
  const matchPicked = async (list: StrongSuggestion[]) => {
    const n = list.length;
    const bills = sendsNow && features.autoMatch ? list.filter((s) => !s.invoice.billId) : [];
    if (n > 1 || bills.length > 0) {
      const one = n === 1 ? list[0].invoice : null;
      const ok = await confirmDialog({
        title: one ? "Post the bill and match it?" : `Match ${n} lines?`,
        message: one
          ? `ScanTrix posts ${one.vendor}${one.number ? ` #${one.number}` : ""} to ${providerName} as a bill, then matches this bank line to it as its payment: one bill and one payment.`
          : sendsNow
            ? `Each line is matched to the bill or invoice shown on its row, and the payment is recorded on it in ${providerName}.${bills.length > 0 ? ` ${bills.length} of the bills ${bills.length === 1 ? "is" : "are"} posted to ${providerName} first.` : ""} A sent line can only be changed in ${providerName}.`
            : "Each line is matched to the bill or invoice shown on its row. You can still change a match afterwards.",
        confirmLabel: one ? "Post bill & match" : `Match ${n}`,
        cancelLabel: "Go back",
      });
      if (!ok) return;
    }
    onAcceptMatches(list);
  };

  const selectedIds = Array.from(selected).filter((id) => rows.some((r) => r.id === id));
  const selectedRows = rows.filter((r) => selectedIds.includes(r.id));
  // A line whose boxes ScanTrix filled in is posted with its own Post button only (24 Nov), never in a batch.
  const aiFilledSelected = selectedRows.filter((r) => r.status === "review" && shownCoding(r, prefillOf(r)).ai.size > 0);
  const postable = selectedRows.filter((r) => r.status === "review" && !aiFilledSelected.includes(r)).map((r) => ({ r, patch: postPatch(r, lookups) }));
  const sendableSelected = selectedRows.filter(isUnsent);
  // Lines still to review with no receipt and no bill behind them (paperwork
  // requests). A handled line would close its request at once (paperwork.ts lineDone).
  const needsPaperwork = selectedRows.filter((r) => tabOf(r) === "review" && !r.attachments?.length && !r.matchedInvoiceId);
  const unsentInTab = rows.filter(isUnsent);
  const postSelected = async () => {
    const ready = postable.filter((p) => p.patch);
    const missing = postable.length - ready.length;
    if (aiFilledSelected.length > 0) showToast(`${aiFilledSelected.length} line${aiFilledSelected.length === 1 ? "" : "s"} with AI-filled boxes skipped: check each one and use its own Post button.`, "info");
    if (ready.length === 0) {
      if (aiFilledSelected.length === 0) showToast("Pick a GL account on the selected lines first.", "warning");
      return;
    }
    // One popup for the batch (with the receipt count) comes from the page (postWarning.ts).
    onPost(ready.map((p) => ({ txn: p.r, patch: p.patch as Partial<BankTransaction> })));
    if (missing > 0) showToast(`${missing} line${missing === 1 ? "" : "s"} skipped: no GL account yet.`, "info");
    setSelected(new Set());
  };
  // Shift-click selects every line between the last one clicked and this one (#9).
  const toggle = (id: string, shift = false) => {
    const order = listRows.map((r) => r.id);
    const from = lastClicked.current ? order.indexOf(lastClicked.current) : -1;
    const to = order.indexOf(id);
    lastClicked.current = id;
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && from >= 0 && to >= 0) {
        for (const rid of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(rid);
        return next;
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Set one field on every selected line still to review (#9).
  const reviewSelected = selectedRows.filter((r) => r.status === "review");
  const allIn = reviewSelected.length > 0 && reviewSelected.every((r) => r.amount > 0);
  const setForSelected = (patch: Partial<BankTransaction>) => {
    if (reviewSelected.length === 0) return;
    onBulkUpdate(
      reviewSelected.map((r) => r.id),
      patch,
    );
    showToast(`Set on ${reviewSelected.length} line${reviewSelected.length === 1 ? "" : "s"}. Check them, then Post.`, "success");
  };

  /** Saves one field of the row's coding. Picking a vendor fills an empty GL / tax from the vendor's defaults. */
  const setVendor = (t: BankTransaction, vendorId: string) => {
    const v = lookups.vendorById.get(vendorId);
    const shown = codingFor(t);
    onUpdate(t.id, {
      vendorId: vendorId || undefined,
      // One payee per line: a vendor replaces a customer (Vendor / Customer, 23 Dec).
      ...(t.customerId ? { customerId: undefined } : {}),
      payee: v?.displayName ?? undefined,
      ...(v?.glAccountId && !shown.glAccountId ? { categoryId: v.glAccountId } : {}),
      ...(v?.taxCodeId && !shown.taxCodeId ? { taxCodeId: v.taxCodeId } : {}),
    });
  };

  const editable = (t: BankTransaction) => t.status === "review";
  // Money in from a customer is matched to its invoices; GL and tax are for expenses (Saurabh, 23 Dec).
  const customerPayment = (t: BankTransaction) => t.amount > 0 && Boolean(t.customerId);
  const pickCustomer = (t: BankTransaction, cu: { id: string; name?: string }) => {
    onUpdate(t.id, { customerId: cu.id, vendorId: undefined, payee: cu.name ?? customerName(cu.id), ...(t.amount > 0 ? { categoryId: undefined, taxCodeId: undefined } : {}) });
    // The match screen opens by itself, with this customer's open invoices (23 Dec).
    if (t.amount > 0) onOpen(t.id, "match");
  };
  const notice = customerNotice(customersStatus, providerName, onRetryCustomers);
  // Dashed outline: ScanTrix filled it in and no person has confirmed it yet.
  const fieldTone = (t: BankTransaction) => (isSuggestedField(t) ? "suggested" : "default");

  const columns: DataTableColumn<BankTransaction>[] = [
    { key: "date", header: "Date", width: LINE_COLUMN_WIDTH.date, render: (t) => <span className="whitespace-nowrap">{t.date}</span> },
    {
      key: "description",
      header: "Description",
      width: LINE_COLUMN_WIDTH.description,
      render: (t) => (
        <button type="button" onClick={() => onOpen(t.id)} className="block w-full min-w-0 text-left" title="Open details">
          <span className="block truncate font-semibold text-content-primary hover:underline">{t.description || "—"}</span>
          <span className="block truncate text-content-secondary">{t.accountName || "—"}</span>
          {t.postingStatus === "failed" && (
            <span className="flex items-start gap-0.5 font-semibold text-status-danger-text" title={t.posting?.error ?? undefined}>
              <AlertTriangle size={12} strokeWidth={2.25} className="mt-0.5 shrink-0" />
              {/* The whole reason, never cut off (21 Dec: "A business validation error has occurred…"). */}
              <span className="whitespace-normal break-words">Not sent to {providerName}: {t.posting?.error ?? "try again."}</span>
            </span>
          )}
          {t.status === "review" && (t.ledgerCandidates?.length ?? 0) > 0 && (
            <span className="flex items-center gap-0.5 truncate font-semibold text-status-warning-text" title={`An entry with the same amount is already in ${providerName}. Open the line to check it.`}>
              <AlertTriangle size={12} strokeWidth={2.25} className="shrink-0" />
              Possibly in {providerName}: check
            </span>
          )}
        </button>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      width: LINE_COLUMN_WIDTH.amount,
      align: "right",
      render: (t) => <span className={`font-semibold ${t.amount < 0 ? "text-status-danger-text" : "text-status-success-text"}`}>{formatAmount(t.amount)}</span>,
    },
    {
      key: "vendor",
      header: "Vendor / Customer",
      width: LINE_COLUMN_WIDTH.vendor,
      render: (t) => {
        if (sureIds.has(t.id)) {
          const v = sureValues(t);
          const name = (v.vendorId && lookups.vendorById.get(v.vendorId)?.displayName) || v.payee;
          return name ? <span className="block truncate font-semibold">{name}</span> : <span className="block truncate text-content-muted">No vendor</span>;
        }
        const c = codingFor(t);
        if (!editable(t)) return <span className="block truncate text-content-secondary">{customerName(t.customerId) || (c.vendorId && lookups.vendorById.get(c.vendorId)?.displayName) || t.payee || "—"}</span>;
        const pre = prefillOf(t);
        const shown = shownCoding(t, pre);
        // No vendor yet: "+ Add" right in the box, one click opens the form with the clean name (24 Nov).
        if (pre?.newVendorName && t.amount < 0 && !shown.vendorId && !t.customerId && !c.payee && !pickingVendor.has(t.id)) {
          return (
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAdding({ txnId: t.id, kind: "vendor", name: pre.newVendorName as string })}
                className="inline-flex h-8 min-w-0 flex-1 items-center gap-1 truncate rounded-md border border-dashed border-accent bg-surface px-[var(--space-sm)] text-caption font-semibold text-accent hover:bg-surface-alt"
                title={`Add "${pre.newVendorName}" as a vendor`}
              >
                <Plus size={13} strokeWidth={2.5} className="shrink-0" />
                <span className="truncate">Add &lsquo;{pre.newVendorName}&rsquo;</span>
              </button>
              <button type="button" className="text-caption text-content-secondary hover:underline" onClick={() => setPickingVendor((prev) => new Set(prev).add(t.id))} title="Pick an existing vendor instead">
                Pick
              </button>
              <AiSign reason={pre.reason} />
            </div>
          );
        }
        const vendorAi = shown.ai.has("vendorId");
        // Vendors and customers in one list, as in QuickBooks (Saurabh, 21 Dec): customers
        // first for money in, vendors first for money out. Ids carry "v:" or "c:".
        const moneyIn = t.amount > 0;
        const addVendor = (name: string) => setAdding({ txnId: t.id, kind: "vendor", name: name || newVendorName(t) });
        // No "Add as new customer" while the list isn't there: it would add a duplicate in QuickBooks (23 Dec).
        const addCustomer =
          onAddCustomer && canAddCustomer(customersStatus)
            ? (name: string) => {
                void onAddCustomer(name || newVendorName(t)).then((cu) => cu && pickCustomer(t, cu));
              }
            : undefined;
        const box = (
          <CreatableCombobox
            floating
            options={moneyIn ? [...customerGroup, ...vendorGroup] : [...vendorGroup, ...customerGroup]}
            noun={moneyIn && addCustomer ? "customer" : "vendor"}
            ariaLabel={`Vendor or customer for ${t.description}`}
            value={t.customerId ? `c:${t.customerId}` : shown.vendorId ? `v:${shown.vendorId}` : ""}
            valueLabel={!c.vendorId && !t.customerId ? c.payee : undefined}
            picks={
              !c.vendorId && !t.customerId && c.offered?.vendorId
                ? [{ id: `v:${c.offered.vendorId}`, reason: c.suggestion?.linkedVendor ? "Picked for this payee before" : "From earlier lines for this payee" }]
                : undefined
            }
            tone={vendorAi ? "suggested" : fieldTone(t)}
            title={c.reason ?? undefined}
            placeholder={moneyIn ? "Customer or vendor" : "Vendor or customer"}
            clearLabel="No vendor or customer"
            notice={notice}
            onSelect={(id) => {
              if (id.startsWith("c:")) pickCustomer(t, { id: id.slice(2) });
              else if (id.startsWith("v:")) setVendor(t, id.slice(2));
              else onUpdate(t.id, { customerId: undefined, vendorId: undefined, payee: undefined });
            }}
            // A name that isn't in either list yet is added from here, with ScanTrix's clean name offered first.
            suggestedNew={newVendorName(t)}
            onAddNew={moneyIn && addCustomer ? addCustomer : addVendor}
            secondAdd={addCustomer ? (moneyIn ? { noun: "vendor", onAdd: addVendor } : { noun: "customer", onAdd: addCustomer }) : undefined}
          />
        );
        return vendorAi && pre ? (
          <div className="relative">
            {box}
            <AiSign reason={pre.reason} />
          </div>
        ) : (
          box
        );
      },
    },
    {
      key: "gl",
      header: "GL account / Match",
      width: LINE_COLUMN_WIDTH.gl,
      render: (t) => {
        if (sureIds.has(t.id)) {
          const v = sureValues(t);
          const why = picksFor(t, lookups, glName).find((p) => p.pick.glAccountId === v.glAccountId)?.reason ?? codingFor(t).reason?.replace(/^Coded by ScanTrix — /, "") ?? "";
          return (
            <>
              <span className="block truncate font-semibold">{glName(v.glAccountId) || "—"}</span>
              <span className="line-clamp-2 text-content-secondary" title={why}>
                {why}
              </span>
            </>
          );
        }
        const c = codingFor(t);
        if (!editable(t)) {
          const [matched] = matchedInvoices(t.matchedInvoiceId, invoiceById);
          const label = matchLabel(t.matchedInvoiceId, invoiceById);
          return (
            <span className="block truncate text-content-secondary" title={label ?? undefined}>
              {t.posting?.found
                ? `Found in ${providerName}: ${t.posting.found.label}${t.posting.found.name ? ` · ${t.posting.found.name}` : ""}`
                : t.status === "matched"
                  ? `${t.amount > 0 ? "Invoice" : "Bill"}: ${matched ? `${matched.kind === "invoice" ? "" : `${matched.vendor} `}${label}` : "matched"}`
                  : t.status === "transfer" ? `Transfer · ${t.transferAccount ?? ""}` : glName(c.glAccountId) || "—"}
            </span>
          );
        }
        // A customer on money in: the payment is matched to its invoice, never coded to an account (23 Dec).
        if (customerPayment(t)) {
          return (
            <button type="button" className={`${ROW_BTN} w-full justify-start`} onClick={() => onOpen(t.id, "match")} title="Pick the open invoices this payment is for">
              Choose invoice
            </button>
          );
        }
        const pre = prefillOf(t);
        const shown = shownCoding(t, pre);
        const glAi = shown.ai.has("glAccountId");
        // Money in: "Match to an invoice" first, then the accounts (income, then liabilities and equity) (23 Dec).
        const glOptions = glOptionsFor(t);
        const glBox = (
          <CreatableCombobox
            floating
            options={t.amount > 0 ? [{ id: MATCH_OPTION, label: "Match to an invoice", group: "Match" }, ...glOptions.map((o) => ({ ...o, group: "GL accounts" }))] : glOptions}
            noun="GL account"
            ariaLabel={`GL account or match for ${t.description}`}
            value={shown.glAccountId ?? ""}
            tone={glAi ? "suggested" : fieldTone(t)}
            title={
              shown.glAccountId
                  ? (c.reason ?? undefined)
                  : `${c.reason ?? "No suggestion yet: no past coding for this payee."}${aiPicksOn ? "" : " AI picks are off for this company (Autopilot > Settings)."}`
            }
            placeholder="GL account"
            clearLabel="No GL account"
            picks={picksFor(t, lookups, glName).map((p) => ({ id: p.pick.glAccountId, reason: p.reason, badge: <ConfidenceLabel level={p.pick.confidence} ai={p.pick.step === "ai"} /> }))}
            onSelect={(id) => setGl(t, id)}
            onAddNew={(name) => setAdding({ txnId: t.id, kind: "gl", name })}
            footerAction={refreshAction}
          />
        );
        // Why a box is empty, or that it holds a guess, on the line itself (30 Dec; on hover only, nobody saw it).
        const note = lineNote(t, { mode, aiPicksOn, shownGl: shown.glAccountId, prefilled: glAi, paired: paired.has(t.id), accountName: glName });
        return (
          <>
            {glAi && pre ? (
              <div className="relative">
                {glBox}
                <AiSign reason={pre.reason} />
              </div>
            ) : (
              glBox
            )}
            {note && <span className="mt-[var(--space-xs)] block whitespace-normal text-caption text-content-secondary">{note}</span>}
          </>
        );
      },
    },
    {
      key: "tax",
      header: "Tax",
      width: LINE_COLUMN_WIDTH.tax,
      render: (t) => {
        if (sureIds.has(t.id)) {
          const tax = sureValues(t).taxCodeId ? lookups.taxById.get(sureValues(t).taxCodeId as string) : undefined;
          return tax ? <span className="block truncate font-semibold">{taxCodeLabel(tax)}</span> : <span className="block truncate text-content-muted">No tax</span>;
        }
        const c = codingFor(t);
        const label = c.taxCodeId ? lookups.taxById.get(c.taxCodeId) : undefined;
        if (!editable(t)) return <span className="block truncate text-content-secondary">{label ? taxCodeLabel(label) : "—"}</span>;
        if (taxOptions.length === 0 || customerPayment(t)) return <span className="text-content-muted">—</span>;
        const pre = prefillOf(t);
        const shown = shownCoding(t, pre);
        const taxAi = shown.ai.has("taxCodeId");
        const taxBox = (
          <CreatableCombobox
            floating
            options={taxOptions}
            noun="tax code"
            ariaLabel={`Tax code for ${t.description}`}
            value={shown.taxCodeId ?? ""}
            tone={taxAi ? "suggested" : fieldTone(t)}
            placeholder="Tax"
            clearLabel="No tax code"
            onSelect={(id) => onUpdate(t.id, { taxCodeId: id || undefined })}
          />
        );
        return taxAi && pre ? (
          <div className="relative">
            {taxBox}
            <AiSign reason={pre.taxSource === "vendor" ? "The vendor's saved tax code." : "The tax code your similar posted items agree on."} />
          </div>
        ) : (
          taxBox
        );
      },
    },
    {
      key: "paperwork",
      header: <Paperclip size={13} strokeWidth={2.25} aria-label="Invoice or receipt" />,
      width: LINE_COLUMN_WIDTH.paperwork,
      render: (t) => {
        if (t.matchedInvoiceId && isLedgerBill(t.matchedInvoiceId)) {
          const [inv] = matchedInvoices(t.matchedInvoiceId, invoiceById);
          const doc = t.amount > 0 ? "an invoice" : "a bill";
          return (
            <span title={inv ? `${inv.vendor} ${matchLabel(t.matchedInvoiceId, invoiceById)}: ${doc} in ${providerName}` : `${doc[0].toUpperCase()}${doc.slice(1)} in ${providerName}`} className="inline-flex text-accent">
              <Paperclip size={16} strokeWidth={2.25} />
            </span>
          );
        }
        if (t.matchedInvoiceId) {
          const inv = invoiceById.get(t.matchedInvoiceId);
          return (
            <Link href={`/invoices/${t.matchedInvoiceId}`} title={inv ? `${inv.vendor}${inv.number ? ` #${inv.number}` : ""} in ScanTrix` : "Invoice in ScanTrix"} className="inline-flex text-accent hover:opacity-80">
              <Paperclip size={16} strokeWidth={2.25} />
            </Link>
          );
        }
        if (t.attachments?.length) {
          const [first] = t.attachments;
          return (
            <button
              type="button"
              onClick={() => qbConnectionId && openAttachment(qbConnectionId, t.id, first.id).catch((e: Error) => showToast(e.message, "error"))}
              title={`Receipt: ${t.attachments.map((a) => a.name).join(", ")}`}
              className="inline-flex text-accent hover:opacity-80"
            >
              <Paperclip size={16} strokeWidth={2.25} />
            </button>
          );
        }
        // No bill and no receipt: shown faintly, so missing paperwork stands out.
        return (
          <span title="No receipt or bill yet. Select the line and use Request paperwork." className="inline-flex text-content-muted opacity-40">
            <Paperclip size={16} strokeWidth={2.25} aria-label="No receipt" />
          </span>
        );
      },
    },
    {
      key: "actions",
      header: "",
      width: LINE_COLUMN_WIDTH.actions,
      align: "right",
      render: (t) => {
        if (sureIds.has(t.id)) {
          return (
            <span className="inline-flex items-center gap-[var(--space-sm)]">
              <button type="button" className={ROW_PRIMARY} onClick={() => void postSure([t])} title={sendsNow ? `Post to ${providerName} with the vendor, GL and tax shown` : "Save as ready to post, with the vendor, GL and tax shown"}>
                Post
              </button>
              <button type="button" className={ROW_BTN} onClick={() => onOpen(t.id)} title="Change the vendor, GL account or tax first">
                Change
              </button>
            </span>
          );
        }
        if (t.postingStatus === "posted") {
          // In the books: locked here; a change is made in QuickBooks/Xero itself.
          const label = `In ${providerName}`;
          if (t.posting?.found) {
            // Entered straight into QuickBooks/Xero; ScanTrix only linked it, so it can be put back.
            return (
              <span className="inline-flex items-center gap-[var(--space-sm)]">
                {t.posting.url ? (
                  <a href={t.posting.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-caption font-semibold text-status-success-text hover:underline" title={`Open in ${providerName}`}>
                    {label}
                    <ExternalLink size={12} strokeWidth={2.25} />
                  </a>
                ) : (
                  <Badge variant="success">{label}</Badge>
                )}
                {onUnlinkFound && (
                  <button type="button" className={ROW_BTN} onClick={() => onUnlinkFound(t.id)} title={`Not this entry: put the line back in To review`}>
                    <Undo2 size={13} strokeWidth={2.25} />
                    Not this
                  </button>
                )}
              </span>
            );
          }
          return t.posting?.url ? (
            <a href={t.posting.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-caption font-semibold text-status-success-text hover:underline" title={`Open in ${providerName}`}>
              {label}
              <ExternalLink size={12} strokeWidth={2.25} />
            </a>
          ) : (
            <Badge variant="success">{label}</Badge>
          );
        }
        if (t.status !== "review") {
          const undo: Partial<BankTransaction> =
            t.status === "transfer" ? { status: "review", transferAccount: undefined } : t.status === "matched" ? { status: "review", matchedInvoiceId: undefined } : { status: "review" };
          const sending = sendingIds.has(t.id) || t.postingStatus === "processing";
          const failed = t.postingStatus === "failed" ? (t.posting?.error ?? "Couldn't send.") : null;
          return (
            <span className="inline-flex items-center gap-[var(--space-sm)]">
              {failed ? (
                <span title={failed} className="inline-flex max-w-[96px] items-center gap-0.5 truncate text-caption font-semibold text-status-danger-text">
                  <AlertTriangle size={13} strokeWidth={2.25} className="shrink-0" />
                  Not sent
                </span>
              ) : (
                <Badge variant={t.status === "matched" || t.status === "ready" ? "success" : "neutral"} className="whitespace-nowrap" title={STATUS_LABEL[t.status]}>
                  {/* Short here: "Ready to post" wrapped onto two lines in the narrow column. */}
                  {t.status === "ready" ? "Ready" : STATUS_LABEL[t.status]}
                </Badge>
              )}
              {onSend && SENDABLE.includes(t.status) && (
                <button type="button" className={ROW_PRIMARY} disabled={sending || Boolean(blocked)} title={blocked ?? (failed ? `${failed} Fix it and try again.` : `Send to ${providerName}`)} onClick={() => onSend([t.id])}>
                  {sending ? <Spinner size="sm" /> : <Send size={13} strokeWidth={2.25} />}
                  {failed ? "Retry" : "Send"}
                </button>
              )}
              <button type="button" className={ROW_BTN} disabled={sending} onClick={() => onUpdate(t.id, undo)} title={t.status === "excluded" ? "Restore" : "Undo"}>
                <Undo2 size={13} strokeWidth={2.25} />
                {t.status === "excluded" ? "Restore" : "Undo"}
              </button>
            </span>
          );
        }
        const patch = postPatch(t, lookups, prefillOf(t));
        return (
          <span className="inline-flex items-center gap-[var(--space-sm)]">
            {customerPayment(t) ? (
              <button type="button" className={ROW_PRIMARY} onClick={() => onOpen(t.id, "match")} title="Pick the open invoices this payment is for">
                Match
              </button>
            ) : (
              <>
                <button type="button" className={ROW_PRIMARY} disabled={!patch} title={patch ? `Post to ${providerName}` : "Pick a GL account first"} onClick={() => patch && onPost([{ txn: t, patch }])}>
                  Post
                </button>
                <button type="button" className={ROW_BTN} onClick={() => onOpen(t.id, "match")} title="Match to a bill or an entry already in the books">
                  Match
                </button>
              </>
            )}
            <button type="button" className={ROW_ICON_BTN} onClick={() => onOpen(t.id, "transfer")} title="Money moved between your own accounts" aria-label="Mark as transfer">
              <ArrowLeftRight size={13} strokeWidth={2.25} />
            </button>
            <button type="button" className={ROW_ICON_BTN} onClick={() => onUpdate(t.id, { status: "excluded", matchedInvoiceId: undefined })} title="Exclude: not part of the books" aria-label="Exclude">
              <EyeOff size={13} strokeWidth={2.25} />
            </button>
          </span>
        );
      },
    },
  ];

  /** What ScanTrix would code a sure line to: its own fill, or the High suggestion ("Suggest only"). */
  const sureValues = (t: BankTransaction) => {
    const c = codingFor(t);
    return c.source === "autopilot" ? c : { ...c, ...(c.offered ?? {}) };
  };
  const postSure = async (lines: BankTransaction[]) => {
    const items = lines.flatMap((t) => {
      const patch = surePatch(t, mode);
      return patch ? [{ txn: t, patch }] : [];
    });
    // The page asks once (count, and lines with no receipt) before posting.
    if (items.length > 0) onPost(items);
  };

  // The line a vendor or GL account is being added from, as it is shown now.
  const addingTxn = adding ? txns.find((x) => x.id === adding.txnId) : undefined;
  const addingCoding = addingTxn ? codingFor(addingTxn) : null;
  // The vendor form, opened from a line: clean name, the suggested GL, no tax; the currency is left for the person to pick.
  const vendorDefaults =
    adding?.kind === "vendor" && addingTxn
      ? vendorFormDefaults({
          typed: adding.name,
          suggestedName: newVendorName(addingTxn),
          // A Low or AI pick never becomes the new vendor's default GL.
          glAccountId: addingCoding?.glAccountId ?? (addingCoding?.suggestion && addingCoding.suggestion.confidence !== "low" ? addingCoding.offered?.glAccountId : undefined),
          currency: lineCurrency(addingTxn, { bankAccounts, named, chart: ledger.accounts, homeCurrency }),
        })
      : null;
  /** A clean vendor name for a payee ScanTrix doesn't know ("Tim Hortons", not "TIM HORTONS #1234 TORONTO"). */
  function newVendorName(t: BankTransaction): string {
    const c = codingFor(t);
    return c.suggestion?.payee || suggestedVendorName(t.merchantName, t.description);
  }

  // Export what's on screen: this tab, with its filters and search (#4, 21 Dec).
  const download = (kind: "csv" | "xlsx") => {
    const lines = exportRows.map((t) => {
      const c = codingFor(t);
      const tax = c.taxCodeId ? lookups.taxById.get(c.taxCodeId) : undefined;
      return {
        date: t.date,
        account: t.accountName ?? "",
        description: t.description,
        payee: (t.amount > 0 ? customerName(t.customerId) : c.vendorId ? lookups.vendorById.get(c.vendorId)?.displayName : undefined) ?? c.payee ?? t.payee ?? "",
        // GL account / Match: a matched line shows what it was matched to.
        glAccount:
          t.status === "matched"
            ? `Match: ${(() => {
                const [m] = matchedInvoices(t.matchedInvoiceId, invoiceById);
                return m ? `${m.vendor} ${matchLabel(t.matchedInvoiceId, invoiceById)}` : "matched";
              })()}`
            : (glName(c.glAccountId) ?? ""),
        tax: tax ? taxCodeLabel(tax) : "",
        amount: t.amount,
        currency: t.currency ?? "",
        status: TAB_LABEL[tabOf(t)],
      };
    });
    const rows = bankExportRows(lines);
    const blob = kind === "csv" ? new Blob(["\uFEFF" + toCsv(rows)], { type: "text/csv;charset=utf-8" }) : new Blob([toXlsx(rows) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bank-lines-${new Date().toISOString().slice(0, 10)}.${kind}`;
    a.click();
    // Revoking at once can cancel the download in older Safari/Firefox.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div>
      <div className="flex flex-col gap-[var(--space-sm)] border-b border-border bg-page p-[var(--space-md)]">
        <p className="text-caption text-content-secondary">
          {counts.all} total · {counts.review} to review · {counts.posted} posted · {counts.matched} matched · {counts.transfers} transfers or excluded
        </p>
        <div className="flex flex-col gap-[var(--space-sm)] lg:flex-row lg:flex-wrap lg:items-center">
          <Tabs
            items={(["review", "posted", "matched", "transfers", "all"] as const).map((v) => ({ value: v, label: TAB_LABEL[v], count: counts[v] }))}
            value={view}
            onChange={(v) => setView(v as ListTab)}
          />
          <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search transactions…" widthClassName="w-full lg:w-72" />
          <SelectDropdown uiSize="sm" aria-label="Dates" value={period} onChange={(e) => setPeriod(e.target.value as DatePeriod)}>
            {(Object.keys(PERIOD_LABEL) as DatePeriod[]).map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABEL[p]}
              </option>
            ))}
          </SelectDropdown>
          {period === "custom" && (
            <div className="flex items-center gap-[var(--space-xs)]">
              <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={DATE_CLASS} />
              <span className="text-caption text-content-secondary">to</span>
              <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={DATE_CLASS} />
            </div>
          )}
          {bounds && period !== "custom" && <span className="text-caption text-content-secondary">{bounds.from} to {bounds.to}</span>}
          {exportRows.length > 0 && (
            <div className="flex items-center gap-[var(--space-xs)] lg:ml-auto">
              <Button size="sm" variant="outline" onClick={() => download("csv")} title="Download the lines on screen as a CSV file">
                <Download size={13} strokeWidth={2.25} />
                CSV
              </Button>
              <Button size="sm" variant="outline" onClick={() => download("xlsx")} title="Download the lines on screen as an Excel file">
                <Download size={13} strokeWidth={2.25} />
                Excel
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEmailing(true)} title="Email the lines on screen to someone">
                <Mail size={13} strokeWidth={2.25} />
                Email
              </Button>
            </div>
          )}
        </div>
        {view === "review" && (
          <RoleInfoBanner>
            {sendsNow
              ? `Post sends a line to ${providerName} straight away, with its vendor, GL account and tax code. It then moves to Posted.`
              : `Post saves a line as ready, with its vendor, GL account and tax code. It stays here until it is sent to ${providerName}.`}
          </RoleInfoBanner>
        )}
        {view !== "posted" && view !== "all" && blocked && <RoleInfoBanner>{blocked}</RoleInfoBanner>}
        {view !== "posted" && view !== "all" && !blocked && onSend && unsentInTab.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)]">
            <p className="text-caption text-content-secondary">
              {unsentInTab.length} {unsentInTab.length === 1 ? "line isn't" : "lines aren't"} in {providerName} yet. Each line is sent once; a sent line can only be changed in {providerName}.
            </p>
            <Button size="sm" disabled={unsentInTab.every((t) => sendingIds.has(t.id))} onClick={() => onSend(unsentInTab.map((t) => t.id))}>
              <Send size={13} strokeWidth={2.25} />
              Send {unsentInTab.length} to {providerName}
            </Button>
          </div>
        )}
      </div>

      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-[var(--space-sm)] border-b border-border bg-surface-alt px-[var(--space-md)] py-[var(--space-sm)]">
          <span className="text-body-sm font-semibold text-content-primary">{selectedIds.length} selected</span>
          {postable.length > 0 && (
            <Button size="sm" onClick={postSelected}>
              Post {postable.length} selected
            </Button>
          )}
          {onSend && !blocked && sendableSelected.length > 0 && (
            <Button
              size="sm"
              onClick={() => {
                onSend(sendableSelected.map((t) => t.id));
                setSelected(new Set());
              }}
            >
              Send {sendableSelected.length} to {providerName}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onBulkUpdate(selectedIds, { status: "excluded", matchedInvoiceId: undefined });
              setSelected(new Set());
            }}
          >
            Exclude selected
          </Button>
          {needsPaperwork.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setRequesting(needsPaperwork)} title="Ask a team member for the receipts of the selected lines that have none">
              <FileQuestion size={14} strokeWidth={2.25} />
              Request paperwork{needsPaperwork.length < selectedRows.length ? ` (${needsPaperwork.length})` : ""}
            </Button>
          )}
          {reviewSelected.length > 0 && (
            <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
              <span className="text-caption text-content-secondary">Set for {reviewSelected.length}:</span>
              <div className="w-44">
                <CreatableCombobox
                  floating
                  options={allIn ? glOptionsFor(reviewSelected[0]) : glOptionsFor(reviewSelected.find((r) => r.amount < 0) ?? reviewSelected[0])}
                  noun="GL account"
                  ariaLabel="GL account for the selected lines"
                  value=""
                  placeholder="GL account"
                  onSelect={(id) => id && setForSelected({ categoryId: id })}
                />
              </div>
              <div className="w-48">
                <CreatableCombobox
                  floating
                  options={allIn ? [...customerGroup, ...vendorGroup] : [...vendorGroup, ...customerGroup]}
                  noun="vendor or customer"
                  ariaLabel="Vendor / Customer for the selected lines"
                  value=""
                  placeholder="Vendor / Customer"
                  onSelect={(id) =>
                    id.startsWith("c:")
                      ? setForSelected({ customerId: id.slice(2), vendorId: undefined, payee: customerName(id.slice(2)) })
                      : id.startsWith("v:") && setForSelected({ vendorId: id.slice(2), customerId: undefined, payee: lookups.vendorById.get(id.slice(2))?.displayName })
                  }
                />
              </div>
              {taxOptions.length > 0 && (
                <div className="w-36">
                  <CreatableCombobox floating options={taxOptions} noun="tax code" ariaLabel="Tax for the selected lines" value="" placeholder="Tax" onSelect={(id) => id && setForSelected({ taxCodeId: id })} />
                </div>
              )}
            </div>
          )}
          <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      {view === "review" && (
        <SuggestedMatches
          suggestions={suggestions}
          lookups={lookups}
          providerName={providerName}
          sends={sendsNow}
          onMatch={(picked) => void matchPicked(picked)}
          onDismiss={(id) => setDismissed((prev) => new Set(prev).add(id))}
          onOpen={(id) => onOpen(id)}
          postsBills={features.autoMatch}
          billWaiting={billWaiting}
          busyIds={matchingIds}
          errors={matchErrors}
        />
      )}

      {view === "review" && shownPairs.length > 0 && (
        <section className="border-b border-border bg-surface-alt" aria-label="Suggested transfers">
          <p className="flex items-center gap-[var(--space-xs)] px-[var(--space-md)] pt-[var(--space-sm)] text-caption font-semibold text-content-primary">
            <ArrowLeftRight size={14} strokeWidth={2.25} />
            Suggested transfers ({shownPairs.length}): the same amount left one of your accounts and arrived in another within 3 days.
          </p>
          <ul className="divide-y divide-border">
            {shownPairs.map((p) => (
              <li key={`${p.out.id}:${p.in.id}`} className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)]">
                <span className="min-w-0 text-body-sm text-content-primary">
                  <span className="font-semibold">
                    Transfer: {p.out.accountName} → {p.in.accountName}, {formatAmount(Math.abs(p.out.amount)).replace(/^-/, "")}
                  </span>
                  <span className="block text-caption text-content-secondary">
                    Out {p.out.date} · {p.out.description || "—"} · In {p.in.date} · {p.in.description || "—"}
                  </span>
                </span>
                <span className="inline-flex items-center gap-[var(--space-xs)]">
                  <button type="button" className={ROW_PRIMARY} disabled={sendingIds.has(p.out.id)} onClick={() => onPostPair(p)} title={sendsNow ? `One transfer in ${providerName}; both lines move to Transfers` : "Mark both lines as a transfer"}>
                    Post
                  </button>
                  <button type="button" className={ROW_BTN} onClick={() => onRefusePair(p)} title="Not a transfer: keep both lines to review and never pair them again">
                    Not this
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sureLines.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-sm)] border-b border-border bg-status-success-bg/40 px-[var(--space-md)] py-[var(--space-xs)]">
          <p className="flex items-center gap-[var(--space-xs)] text-caption text-content-primary">
            <CheckCircle2 size={14} strokeWidth={2.25} className="text-status-success-text" />
            ScanTrix picked {sureLines.length} line{sureLines.length === 1 ? "" : "s"} (highlighted, at the top): 3 past lines on the same vendor, GL and tax. Check, then post.
          </p>
          <Button size="sm" onClick={() => void postSure(sureLines)}>
            Post all {sureLines.length}
          </Button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="p-[var(--space-lg)] text-center text-body-sm text-content-secondary">{view === "review" && suggestions.length > 0 ? "No other lines to review: the rest are in Suggested matches above." : "No transactions match these filters."}</div>
      ) : (
        <DataTable
          columns={columns}
          rows={listRows}
          getRowClassName={(t) => (sureIds.has(t.id) ? "bg-status-success-bg/40" : "")}
          getRowKey={(t) => t.id}
          bordered={false}
          maxHeightClassName="max-h-[640px]"
          minWidthClassName={LINE_TABLE_MIN_WIDTH}
          selectedKeys={selected}
          onToggleRow={(t, shift) => toggle(t.id, shift)}
          onToggleAll={(checked) => setSelected(checked ? new Set(listRows.map((r) => r.id)) : new Set())}
        />
      )}

      {emailing && <EmailInvoiceListModal invoiceIds={exportRows.map((t) => t.id)} endpoint="/api/bank-transactions/email-list" idsField="ids" noun="bank line" onClose={() => setEmailing(false)} />}

      {requesting && (
        <RequestPaperworkModal
          lines={requesting}
          onClose={() => setRequesting(null)}
          onSent={() => {
            setSelected(new Set());
            onPaperworkRequested?.();
          }}
        />
      )}
      <AddVendorModalV2
        open={adding?.kind === "vendor"}
        onClose={() => setAdding(null)}
        initialName={vendorDefaults?.name ?? ""}
        initialGlAccountId={vendorDefaults?.glAccountId ?? ""}
        initialTaxCodeId={vendorDefaults?.taxCodeId ?? ""}
        initialCurrency={vendorDefaults?.currency}
        onCreated={(vendor) => {
          if (!adding) return;
          onUpdate(adding.txnId, newVendorPatch(vendor, addingCoding ?? {}));
        }}
      />
      <AddGlAccountModalV2
        open={adding?.kind === "gl"}
        onClose={() => setAdding(null)}
        initialName={adding?.kind === "gl" ? adding.name : ""}
        onCreated={(gl) => {
          if (adding) onUpdate(adding.txnId, { categoryId: gl.qbAccountId });
        }}
      />
    </div>
  );
}
