"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Copy,
  Download,
  GripVertical,
  Plus,
  Printer,
  RefreshCw,
  Save,
  StickyNote,
  Trash2,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { CSSProperties } from "react";
import { PointerEvent as ReactPointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { BrandIcon } from "@/components/icons/BrandIcon";
import { useInvoiceSuggestions } from "@/components/v2/invoices/useInvoiceSuggestions";
import { ConfidenceLabel } from "@/components/v2/suggestions/ConfidenceLabel";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { AiSign, InlineEditField, SelectDropdown, CreatableCombobox } from "@/components/v2/ui";
import { prefillTaxCode } from "@/lib/suggestions/prefill";
import { sameVendorName } from "@/lib/suggestions/invoicePicks";
import { withoutAiFill, type AiFilled } from "@/components/v2/invoices/aiFill";
import type { InlineEditFieldHandle } from "@/components/v2/ui";
import { AddGlAccountModalV2 } from "@/components/v2/glTaxCode/AddGlAccountModalV2";
import { AddVendorModalV2 } from "@/components/v2/vendors/AddVendorModalV2";
import { VendorResolutionDialogV2 } from "@/components/v2/invoices/VendorResolutionDialogV2";
import { FixedAssetFields, fixedAssetSwitchOn, useFixedAssetTags } from "@/components/v2/invoices/FixedAssetFields";
import { PrepaymentFields, prepaymentError } from "@/components/v2/invoices/PrepaymentFields";
import { InvoiceHeroCard, type ReviewIssue } from "@/components/v2/invoices/InvoiceHeroCard";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  getInvoiceDetails,
  getInvoices,
  postInvoiceToQuickBooks,
  rejectInvoice,
  updateInvoiceExtractedData,
} from "@/store/invoice/invoiceApi";
import type { Discount, ExtraCharge, ExtractedData, InvoiceRecord, LineItem } from "@/store/invoice/invoiceSlice";
import { parseAmount } from "@/components/v2/bankTransactions/csv";
import {
  fetchQuickBooksAccounts,
  fetchQuickBooksTaxCodes,
  fetchQuickBooksVendors,
} from "@/store/quickBooks/quickBooksApi";
import { clearVendorResolutionForOtherInvoice, setSelectedVendor } from "@/store/vendor/vendorSlice";
import { CURRENCY_OPTIONS } from "@/lib/currencies";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import { formatDetailAmount, formatDetailDateTime, resolveInvoiceDetailType } from "@/lib/invoiceDetailTheme";
import { getUserDisplayName, translateInvoiceReason } from "@/lib/invoiceDisplay";
import {
  computeLineItemsTax,
  formatTaxRate,
  taxCodeId as getTaxCodeId,
  taxCodeLabel as getTaxCodeLabel,
  taxCodeForRate,
  taxCodeName,
} from "@/lib/quickbooks/taxCode";
import {
  billToMismatch,
  buildPatternIndex,
  effectiveTaxCode,
  explainTotalMismatch,
  isTaxMismatchReason,
  lastInvoiceTaxCode,
  patternConflict,
  patternConflictText,
  rankSuggestedVendors,
} from "@/lib/invoiceReviewChecks";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";
import { selectActiveConnection } from "@/store/quickBooks/quickBooksSlice";

// Zoom only applies to the <img> case — a PDF's own embedded viewer already
// has native zoom/scroll. Ported from InvoiceReviewContent (v1) so the two
// screens' scanned-copy viewers behave identically.
const SCAN_MIN_ZOOM = 1;
const SCAN_MAX_ZOOM = 3;
const SCAN_ZOOM_STEP = 0.5;

// Drag-to-resize range for the Scanned Copy column's width.
const ASIDE_DEFAULT_WIDTH = 400;
const ASIDE_MIN_WIDTH = 300;
const ASIDE_MAX_WIDTH = 680;

// Line 2 of every line item / extra charge / discount: its fields under the
// description, in shared columns so amounts line up across all three lists.
export const ROW_FIELDS_CLASS =
  "mt-[var(--space-xs)] grid grid-cols-2 items-end gap-[var(--space-sm)] pl-[calc(24px+var(--space-sm))] md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]";
export const FIELD_LABEL_CLASS = "flex min-w-0 flex-col gap-[2px]";

// Review screen: one row per line item / extra charge / discount —
// item | GL | Tax | Qty | Unit price | Amount | actions — shared by all three
// lists so amounts line up. One row from xl only: an inline edit needs ~120px
// for its input and save/cancel buttons. Below xl the cells wrap.
const LINE_ROW_CLASS =
  "grid grid-cols-2 items-center gap-[var(--space-sm)] md:grid-cols-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_120px_136px_136px_56px]";
// The column header row replaces these labels from xl up.
const CELL_LABEL_CLASS = "text-tiny text-content-muted xl:hidden";
// The item cell takes the whole first line until the columns fit on one row.
const ITEM_CELL_CLASS = "col-span-2 flex min-w-0 items-center gap-[var(--space-sm)] md:col-span-5 xl:col-span-1";
// Actions take a line of their own until xl.
const ACTIONS_CELL_CLASS = "col-span-2 flex items-center justify-end gap-[var(--space-xs)] md:col-span-5 xl:col-span-1";

function LineHeaderRow({ labels }: { labels: [string, string, string, string, string, string] }) {
  return (
    <div aria-hidden className={`${LINE_ROW_CLASS} border-b border-border pb-[var(--space-xs)] text-tiny font-semibold text-content-muted max-xl:hidden`}>
      {labels.map((label, i) => (
        <span key={i} className={i >= 3 ? "text-right" : ""}>
          {label}
        </span>
      ))}
    </div>
  );
}

interface NormalizedInvoiceData {
  vendor: string;
  vendorAddress: string;
  vendorBankDetails: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  amountBeforeTax: string;
  taxAmount: string;
  totalAfterTax: string;
  currency: string;
  glAccountId: string;
  taxCodeId: string;
  itemDescriptionsText: string;
}

function safeValue(value?: string | number | null): string {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function cleanValue(value?: string | null): string {
  if (!value || !String(value).trim()) return "";
  return String(value).trim();
}

// A line item's amount is always quantity × unit price — never the raw
// extracted "amount" field, which is a separate LLM guess that can disagree
// with qty×unitPrice (the two are independently extracted, so nothing
// guarantees they agree). Applied both on load (so a stale/wrong extracted
// amount never even shows up) and on every quantity/unitPrice edit.
function computeLineItemAmount(quantity: number, unitPrice: number): number {
  return parseFloat(((Number(quantity) || 0) * (Number(unitPrice) || 0)).toFixed(2));
}

function withComputedLineItemAmounts(items: LineItem[]): LineItem[] {
  return items.map((item) => ({ ...item, amount: computeLineItemAmount(item.quantity, item.unitPrice) }));
}

// Fills each line's GL/tax code from the invoice-level (vendor) ones where
// the line has none yet, so every line shows — and saves — an explicit value.
// Lines that already carry their own value are left alone.
function withLineDefaults(items: LineItem[], glAccountId: string, taxCodeId: string): LineItem[] {
  return items.map((item) => ({
    ...item,
    glAccountId: item.glAccountId || glAccountId || undefined,
    taxCodeId: item.taxCodeId || taxCodeId || null,
  }));
}

// GL-only counterpart of withLineDefaults for extra charges and discounts —
// extra charges are always posted non-taxable and a discount's tax code is
// only ever set explicitly, so there's no tax code to default.
const scanAmount = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? (parseAmount(v) ?? 0) : 0);
const scanRows = (rows: unknown) =>
  Array.isArray(rows)
    ? rows
        .map((r) => ({ description: typeof r?.description === "string" ? r.description : "", amount: scanAmount(r?.amount) }))
        .filter((r) => r.amount !== 0)
    : [];

// The stored scan with subtotal, charges and discounts as the model read them
// (no llmResponse, e.g. from the list: extractedData as stored).
function scannedAmounts(record: InvoiceRecord | null | undefined): ExtractedData | undefined {
  const data = record?.extractedData;
  const raw = record?.pipelineLog?.llmResponse;
  if (!data || !raw) return data;
  return { ...data, amountBeforeTax: scanAmount(raw.amountBeforeTax), extraCharges: scanRows(raw.extraCharges), discounts: scanRows(raw.discounts) };
}

function withGlDefaults<T extends { glAccountId?: string | null }>(rows: T[], glAccountId: string): T[] {
  return rows.map((row) => ({ ...row, glAccountId: row.glAccountId || glAccountId || null }));
}

// Extracted dates can arrive in whatever format the scan produced. Normalizes
// what it can into YYYY-MM-DD (what <input type="date"> requires) and
// returns "" for anything it can't confidently parse.
function toDateInputValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Field names match the authoritative ported contract (invoiceSlice.ts's
// ExtractedData / invoiceApi.ts's PostInvoiceExtractedData) — see the
// identical helper in InvoiceReviewContent.tsx (v1) for the full rationale.
function normalizeInvoiceData(data: {
  vendorName?: string;
  vendorAddress?: string | null;
  bankingDetails?: string | null;
  invoiceNumber?: string;
  invoiceDate?: string | null;
  dueDate?: string | null;
  amountBeforeTax?: number;
  taxAmount?: number;
  totalAmount?: number;
  currency?: string;
  glAccountId?: string | null;
  taxCodeId?: string | null;
  description?: string | null;
  lineItems?: LineItem[];
  extraCharges?: ExtraCharge[];
  discounts?: Discount[];
}): NormalizedInvoiceData {
  // When the subtotal wasn't extracted but line items were, derive it from
  // the line items' own sum — NOT netting extraCharges/discounts in here,
  // since those are separate, total-level adjustments (see computedTotal
  // below); folding them into amountBeforeTax too would make it disagree
  // with the line items sum it was just derived from.
  let amountBeforeTax = data.amountBeforeTax;
  if (amountBeforeTax == null && Array.isArray(data.lineItems) && data.lineItems.length > 0) {
    amountBeforeTax = parseFloat(
      data.lineItems.reduce((s, i) => s + (Number(i.amount) || i.quantity * i.unitPrice || 0), 0).toFixed(2),
    );
  }

  return {
    vendor: safeValue(data.vendorName),
    vendorAddress: safeValue(data.vendorAddress),
    vendorBankDetails: safeValue(data.bankingDetails),
    invoiceNumber: safeValue(data.invoiceNumber),
    invoiceDate: safeValue(data.invoiceDate),
    dueDate: safeValue(data.dueDate),
    amountBeforeTax: safeValue(amountBeforeTax),
    taxAmount: safeValue(data.taxAmount),
    totalAfterTax: safeValue(data.totalAmount),
    currency: safeValue(data.currency),
    glAccountId: safeValue(data.glAccountId),
    taxCodeId: safeValue(data.taxCodeId),
    itemDescriptionsText: safeValue(data.description),
  };
}

function getInitialFieldErrors(data: NormalizedInvoiceData): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!cleanValue(data.vendor)) errors.vendor = "Vendor name is required";
  if (!cleanValue(data.currency)) errors.currency = "Currency is required";
  if (!cleanValue(data.invoiceNumber)) errors.invoiceNumber = "Invoice number is required";
  if (!cleanValue(data.amountBeforeTax)) errors.amountBeforeTax = "Amount before tax is required";
  if (!cleanValue(data.totalAfterTax)) errors.totalAfterTax = "Total amount is required";
  if (!cleanValue(data.glAccountId)) errors.glAccountId = "GL account is required";
  return errors;
}

// Confidence → tier mapping, restyled onto this app's existing semantic
// status tokens (status-success/warning/danger) instead of the bespoke hex
// ramp InvoiceReviewContent (v1) ports from mobile — same 3 thresholds,
// same functional meaning (what it requires before posting), just mapped to
// this repo's real token system instead of inline hex.
type ConfidenceTier = "success" | "warning" | "danger";

function getConfidenceTier(score: number): ConfidenceTier {
  if (score >= 90) return "success";
  if (score >= 70) return "warning";
  return "danger";
}

// "{provider}" is replaced with the active company's accounting software.
const TIER_COPY: Record<ConfidenceTier, { status: string; action: string }> = {
  success: { status: "High confidence", action: "Post to {provider}" },
  warning: { status: "Review required", action: "Review & Approve" },
  danger: { status: "Low confidence", action: "Post Manually" },
};

const TIER_CLASSES: Record<ConfidenceTier, { bg: string; border: string; text: string }> = {
  success: { bg: "bg-status-success-bg", border: "border-status-success-border", text: "text-status-success-text" },
  warning: { bg: "bg-status-warning-bg", border: "border-status-warning-border", text: "text-status-warning-text" },
  danger: { bg: "bg-status-danger-bg", border: "border-status-danger-border", text: "text-status-danger-text" },
};

// Collapsible card shell shared by every content section on this screen
// (Invoice Information, Financial Summary, Line Items, Extra Charges) —
// screen-local, matching the precedent of v1's own local SectionHeader.
function SectionCard({
  title,
  badge,
  hint,
  children,
  defaultOpen = true,
  forceOpen,
}: {
  title: string;
  badge?: ReactNode;
  hint?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  // Pops a collapsed-by-default section back open when it starts containing
  // something the user needs to see right now (a validation error) — e.g.
  // Vendor Details/Financial Summary default closed, but a failed
  // required-field check should still reveal them instead of hiding the bad
  // field behind a closed accordion.
  forceOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen || !!forceOpen);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-[var(--space-sm)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-sm)] text-left"
      >
        <span className="flex flex-wrap items-center gap-[var(--space-sm)]">
          <span className="text-caption font-bold uppercase tracking-wide text-content-secondary">{title}</span>
          {badge}
        </span>
        {open ? (
          <ChevronUp size={16} strokeWidth={2} className="shrink-0 text-content-muted" />
        ) : (
          <ChevronDown size={16} strokeWidth={2} className="shrink-0 text-content-muted" />
        )}
      </button>
      {open && (
        <div className="flex flex-col">
          {hint && <p className="px-[var(--space-md)] pt-[var(--space-sm)] text-tiny text-content-muted">{hint}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

// Read-only amount styled exactly like InlineEditField's display state (same
// padding, text-body-sm, regular weight) — so computed Financial Summary
// values look the same as the editable ones they replaced.
function ReadOnlyAmount({ children, className = "text-content-primary" }: { children: ReactNode; className?: string }) {
  return (
    <div className="flex w-full justify-end px-[var(--space-xs)] py-[var(--space-xs)]">
      <span className={`min-w-0 truncate text-body-sm ${className}`}>{children}</span>
    </div>
  );
}

// Label-left/value-right row, matching the read-only invoice detail screen's
// layout but with the value slot taking an editable control.
function FieldRow({
  id,
  label,
  required,
  stacked,
  highlight,
  children,
}: {
  id?: string;
  label: string;
  required?: boolean;
  stacked?: boolean;
  highlight?: boolean;
  children: ReactNode;
}) {
  return (
    <div id={id} className="scroll-mt-24 border-b border-border px-[var(--space-md)] py-[var(--space-sm)] last:border-b-0">
      <div className={stacked ? "flex flex-col gap-[var(--space-xs)]" : "flex items-center justify-between gap-[var(--space-md)]"}>
        <span className={`shrink-0 text-body-sm font-medium text-content-secondary ${highlight ? "self-center" : ""}`}>
          {label}
          {required && <span className="text-status-danger-text"> *</span>}
        </span>
        <div className={stacked ? "w-full" : "min-w-0 flex-1"}>{children}</div>
      </div>
    </div>
  );
}

/** `returnTo`: where Back and a claim receipt's Save go (an in-app path, e.g. the expense claim it was opened from). */
export function InvoiceReviewContentV2({ invoiceId, returnTo }: { invoiceId: string; returnTo?: string }) {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const provider = useActiveProvider();

  // Only this page's invoice — on back/forward between invoices the store
  // still holds the previous one until the fetch lands, and showing it here
  // displayed (and on the vendor page, could leave) the wrong invoice.
  const invoiceObject = useAppSelector((state) =>
    state.invoice.selectedInvoice?._id === invoiceId ? state.invoice.selectedInvoice : null,
  );
  const fetchError = useAppSelector((state) => state.invoice.error);
  // Declared here (rather than just above their own populating effects
  // further down) so the invoiceId-switch effect below can reset them
  // without referencing a setter before its useState declaration.
  const [originalExtractedTotal, setOriginalExtractedTotal] = useState<number | null>(null);
  const [frozenConfidenceScore, setFrozenConfidenceScore] = useState<number | null>(null);
  const rejecting = useAppSelector((state) => state.invoice.rejecting);
  const posting = useAppSelector((state) => state.invoice.posting);
  const updatingExtractedData = useAppSelector((state) => state.invoice.updatingExtractedData);
  const vendors = useAppSelector((state) => state.quickBooks.vendors);
  const vendorsLoading = useAppSelector((state) => state.quickBooks.vendorsLoading);
  const glAccounts = useAppSelector((state) => state.quickBooks.accounts);
  const glAccountsLoading = useAppSelector((state) => state.quickBooks.accountsLoading);
  const glAccountsError = useAppSelector((state) => state.quickBooks.accountsError);
  const taxCodes = useAppSelector((state) => state.quickBooks.taxCodes);
  const taxCodesLoading = useAppSelector((state) => state.quickBooks.taxCodesLoading);
  const taxCodesError = useAppSelector((state) => state.quickBooks.taxCodesError);
  const realmId = useAppSelector((state) => state.quickBooks.realmId);
  // A cold deep link renders before AppShell picks the company; fetching then
  // sends no X-QB-Id and the API answers 400 (same as InvoiceDetailContentV2).
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const activeConnection = useAppSelector(selectActiveConnection);
  const invoicesLoading = useAppSelector((state) => state.invoice.loading);
  // A vendor resolution belongs to ONE invoice — see vendorSlice.ts. Gated
  // here (as well as cleared in the mount effect below) because the first
  // render happens before that effect runs.
  const vendorResolutionInvoiceId = useAppSelector((state) => state.vendor.forInvoiceId);
  const resolutionIsForThisInvoice = vendorResolutionInvoiceId === invoiceId;
  const createdVendorRaw = useAppSelector((state) => state.vendor.createdVendor);
  const selectedVendorRaw = useAppSelector((state) => state.vendor.selectedVendor);
  const createdVendor = resolutionIsForThisInvoice ? createdVendorRaw : null;
  const selectedVendor = resolutionIsForThisInvoice ? selectedVendorRaw : null;
  const accessToken = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const allInvoices = useAppSelector((state) => state.invoice.invoices);
  const patternIndex = useMemo(() => buildPatternIndex(allInvoices), [allInvoices]);

  const [scanLoading, setScanLoading] = useState(true);
  const [scanZoom, setScanZoom] = useState(1);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [vendorDialogOpen, setVendorDialogOpen] = useState(false);
  const [addVendorOpen, setAddVendorOpen] = useState(false);
  const [addVendorName, setAddVendorName] = useState("");
  const [addGlOpen, setAddGlOpen] = useState(false);
  const [addGlName, setAddGlName] = useState("");
  const quickActionsRef = useRef<HTMLDivElement>(null);

  // Drag-to-resize width for the Scanned Copy column.
  const [asideWidth, setAsideWidth] = useState(ASIDE_DEFAULT_WIDTH);
  const asideResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleAsideResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    asideResizeRef.current = { startX: event.clientX, startWidth: asideWidth };
  };

  const handleAsideResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!asideResizeRef.current) return;
    // The panel is on the left, so dragging right (positive clientX delta)
    // should widen it.
    const delta = event.clientX - asideResizeRef.current.startX;
    const next = Math.min(ASIDE_MAX_WIDTH, Math.max(ASIDE_MIN_WIDTH, asideResizeRef.current.startWidth + delta));
    setAsideWidth(next);
  };

  const handleAsideResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    asideResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    dispatch(clearVendorResolutionForOtherInvoice(invoiceId));
    // A genuine invoice switch (not a same-invoice Save refresh) — let
    // originalExtractedTotal/frozenConfidenceScore be captured fresh for
    // whichever invoice loads next.
    setOriginalExtractedTotal(null);
    setFrozenConfidenceScore(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceId]);

  useEffect(() => {
    if (!qbConnectionId) return;
    dispatch(getInvoiceDetails(invoiceId));
    // Pull the full invoice list so the pre-post duplicate-number check below
    // can compare against every invoice this tab knows about — skipped when
    // already loaded/loading so opening invoice after invoice doesn't
    // re-fetch the same list every single time (this, plus the same gap in
    // the vendors/accounts/taxCodes effect below, was still tripping the
    // global rate limiter on rapid invoice navigation even after
    // GlobalSearchBar was fixed).
    if (allInvoices.length === 0 && !invoicesLoading) dispatch(getInvoices());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceId, qbConnectionId]);

  // A bad/stale/deleted invoiceId (e.g. an old bookmarked link, or the
  // invoice was deleted from another tab) — bounce back to the list instead
  // of leaving the user stuck on this page staring at "Invoice not found".
  // Same pattern as InvoiceDetailContentV2.
  // Keyed on THIS invoice's detail fetch failing, not the shared `error` —
  // a stale error from another invoice thunk would otherwise bounce a valid
  // invoice back to the list before its own fetch even ran.
  const detailsFailed = useAppSelector((state) => state.invoice.invoiceDetailsErrorFor === invoiceId);
  // Only a real 404 means gone; any other error shows "Try again" below.
  const notFound = useAppSelector((state) => detailsFailed && state.invoice.invoiceDetailsErrorStatus === 404);
  useEffect(() => {
    if (!notFound || invoiceObject) return;
    showToast(typeof fetchError === "string" ? fetchError : "This invoice could not be found.", "error");
    router.replace("/invoices");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchError is only the toast text
  }, [notFound, invoiceObject, router]);

  useEffect(() => {
    if (!accessToken || !qbConnectionId) return;
    // Sequential, not parallel — see InvoiceReviewContent.tsx (v1) for why:
    // near-simultaneous requests sharing one QuickBooks connection can race a
    // backend token refresh. Each one only fires if that list is BOTH empty
    // and not already loading, same guard as GlobalSearchBar — otherwise
    // every invoice opened re-fetches all three lists again even though
    // they're already in the store.
    (async () => {
      if (vendors.length === 0 && !vendorsLoading) await dispatch(fetchQuickBooksVendors({ accessToken }));
      if (glAccounts.length === 0 && !glAccountsLoading) await dispatch(fetchQuickBooksAccounts({ accessToken }));
      if (taxCodes.length === 0 && !taxCodesLoading) await dispatch(fetchQuickBooksTaxCodes({ accessToken }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, qbConnectionId]);

  useEffect(() => {
    if (!quickActionsOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (quickActionsRef.current && !quickActionsRef.current.contains(event.target as Node)) {
        setQuickActionsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [quickActionsOpen]);

  const rawData = invoiceObject?.extractedData || {};
  // Reachable for two flows: a pending invoice's actual review (reject/post),
  // and the "edit" pencil on an already-posted invoice's detail page — the
  // latter just patches fields via updateInvoiceExtractedData.
  const invoiceType = resolveInvoiceDetailType(invoiceObject?.postedStatus);
  const isPendingReview = invoiceType === "pending";
  const confidenceScore = Number.isFinite(Number(invoiceObject?.confidenceScore))
    ? Math.max(0, Math.min(100, Number(invoiceObject?.confidenceScore)))
    : 0;
  // Was `useState(confidenceScore)` — a lazy initializer that runs on this
  // component's very first render, which on a hard/direct navigation to this
  // URL (store empty, invoiceObject not loaded yet) froze at 0 forever,
  // permanently misrendering the confidence tier as "danger" (red) even once
  // the real score arrived. A soft client-side navigation (e.g. the Edit
  // button on the detail page for the same invoice) never showed this,
  // because invoiceObject was already populated in the store by the time
  // this component mounted. Same bug class, same fix, as
  // originalExtractedTotal above: seed null, capture once real data lands.
  useEffect(() => {
    if (frozenConfidenceScore === null && invoiceObject?.confidenceScore != null) {
      setFrozenConfidenceScore(confidenceScore);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceObject, frozenConfidenceScore]);
  const tier = useMemo(() => getConfidenceTier(frozenConfidenceScore ?? 0), [frozenConfidenceScore]);
  const statusHistory = invoiceObject?.statusHistory || [];
  const latestStatus = statusHistory.length > 0 ? statusHistory[statusHistory.length - 1] : null;
  const postingReason = latestStatus?.reason || "";
  // The API's tax reason says "the vendor has no tax code" — it is never a vendor reason.
  const vendorResolutionRequired =
    isPendingReview && postingReason.toLowerCase().includes("vendor") && !isTaxMismatchReason(postingReason);
  // A vendor linked by an earlier Save counts too (N5).
  const vendorIsResolved = !!(selectedVendor || createdVendor || invoiceObject?.vendor?.vendorDbId);
  const reasonDisplay = useMemo(() => translateInvoiceReason(postingReason), [postingReason]);
  const glAccountsErrorDisplay = useMemo(() => translateInvoiceReason(glAccountsError), [glAccountsError]);
  const taxCodesErrorDisplay = useMemo(() => translateInvoiceReason(taxCodesError), [taxCodesError]);
  const lastModifiedByName = getUserDisplayName(latestStatus?.changedBy);

  const [invoice, setInvoice] = useState<NormalizedInvoiceData>(() => normalizeInvoiceData(rawData));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>(() =>
    getInitialFieldErrors(normalizeInvoiceData(rawData)),
  );
  const [lineItems, setLineItems] = useState<LineItem[]>(() => withComputedLineItemAmounts(rawData.lineItems || []));
  const [extraCharges, setExtraCharges] = useState<ExtraCharge[]>(() => rawData.extraCharges || []);
  const [discounts, setDiscounts] = useState<Discount[]>(() => rawData.discounts || []);
  // Distinguishes "this invoice never had line items" (nothing to derive
  // Before Tax from — leave whatever was extracted/typed alone) from "line
  // items existed and the user just deleted the last one" (Before Tax should
  // follow them back down to 0, not get stuck at its last-synced value).
  // Reset whenever the underlying invoice changes, alongside lineItems itself.
  const hadLineItemsRef = useRef((rawData.lineItems?.length ?? 0) > 0);
  // Enter in a row's description jumps straight to that row's next field
  // (line item → unit price, extra charge/discount → amount). Keyed by row index.
  const unitPriceFieldRefs = useRef<Record<number, InlineEditFieldHandle | null>>({});
  const extraChargeAmountFieldRefs = useRef<Record<number, InlineEditFieldHandle | null>>({});
  const discountAmountFieldRefs = useRef<Record<number, InlineEditFieldHandle | null>>({});

  // The list/dashboard pre-seed selectedInvoice so this form is editable
  // immediately; getInvoiceDetails then replaces it with the same invoice's
  // fresh copy. Applying that copy over edits made in the meantime wiped them,
  // so a refresh of the SAME invoice only resets an untouched form.
  const resetForInvoiceIdRef = useRef<string | null>(null);
  const userEditedRef = useRef(false);
  // Service period + whether it posts as a prepayment (on: null = undecided).
  const [prepayment, setPrepayment] = useState<{ start: string; end: string; on: boolean | null }>({ start: "", end: "", on: null });
  // "Treat as fixed asset" as the user set it on this visit; null = follow the GL (fixedAssetSwitchOn).
  const [fixedAssetChoice, setFixedAssetChoice] = useState<boolean | null>(null);
  // The prepayment / fixed-asset sections show only when one is detected, on or
  // asked for (feedback 2026-12-19: "only when detected").
  const [showTreatments, setShowTreatments] = useState(false);
  // Extra Charges / Discounts cards show only when ticked; ticked on load when scanned (feedback #47).
  const [showCharges, setShowCharges] = useState(() => (rawData.extraCharges?.length ?? 0) > 0);
  const [showDiscounts, setShowDiscounts] = useState(() => (rawData.discounts?.length ?? 0) > 0);
  const [aiFilled, setAiFilled] = useState<AiFilled | null>(null);
  // The invoiceObject the form state was last reset from: the AI fill waits for it so it never reads a stale form.
  const [formSource, setFormSource] = useState<unknown>(null);
  // The GL before "Book as fixed asset" switched it to a fixed-asset account (put back on undo).
  const glBeforeAssetRef = useRef<string | null>(null);

  // Full reset only when the underlying invoice itself changes — see
  // InvoiceReviewContent.tsx (v1) for why this deliberately does NOT re-run
  // when selectedVendor/createdVendor change on their own.
  useEffect(() => {
    const currentId: string | null = invoiceObject?._id ?? null;
    if (currentId && currentId === resetForInvoiceIdRef.current && userEditedRef.current) return;
    resetForInvoiceIdRef.current = currentId;
    userEditedRef.current = false;
    const normalized = normalizeInvoiceData(invoiceObject?.extractedData || {});
    if (selectedVendor?.displayName) normalized.vendor = selectedVendor.displayName;
    else if (createdVendor?.name) normalized.vendor = createdVendor.name;
    if (!normalized.glAccountId) {
      normalized.glAccountId = selectedVendor?.glAccountId || createdVendor?.glAccountId || "";
    }
    if (!normalized.taxCodeId) {
      normalized.taxCodeId = selectedVendor?.taxCodeId || createdVendor?.taxCodeId || "";
    }
    setInvoice(normalized);
    setFieldErrors(getInitialFieldErrors(normalized));
    setLineItems(
      withLineDefaults(
        withComputedLineItemAmounts(invoiceObject?.extractedData?.lineItems || []),
        normalized.glAccountId,
        normalized.taxCodeId,
      ),
    );
    setExtraCharges(withGlDefaults(invoiceObject?.extractedData?.extraCharges || [], normalized.glAccountId));
    setDiscounts(withGlDefaults(invoiceObject?.extractedData?.discounts || [], normalized.glAccountId));
    setPrepayment({
      start: toDateInputValue(invoiceObject?.extractedData?.servicePeriodStart ?? ""),
      end: toDateInputValue(invoiceObject?.extractedData?.servicePeriodEnd ?? ""),
      on: invoiceObject?.extractedData?.isPrepayment ?? null,
    });
    setFixedAssetChoice(null);
    setShowTreatments(false);
    setShowCharges((invoiceObject?.extractedData?.extraCharges?.length ?? 0) > 0);
    setShowDiscounts((invoiceObject?.extractedData?.discounts?.length ?? 0) > 0);
    setAiFilled(null);
    setFormSource(invoiceObject);
    glBeforeAssetRef.current = null;
    hadLineItemsRef.current = (invoiceObject?.extractedData?.lineItems?.length ?? 0) > 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceObject]);

  // Vendor picked/resolved after the invoice already loaded — patch only the
  // vendor-derived fields onto whatever's currently in the form.
  useEffect(() => {
    if (!selectedVendor && !createdVendor) return;
    const vGl = selectedVendor?.glAccountId || createdVendor?.glAccountId || "";
    const vTax = selectedVendor?.taxCodeId || createdVendor?.taxCodeId || "";
    // The vendor's own mapping beats an AI fill: the AI value counts as empty
    // here, on the invoice and on every row still holding it.
    const aiGl = aiFilled?.gl && vGl ? aiFilled.gl.id : null;
    const aiTax = aiFilled?.tax && vTax ? aiFilled.tax.id : null;
    const merged = {
      ...invoice,
      vendor: selectedVendor?.displayName || createdVendor?.name || invoice.vendor,
      glAccountId: (invoice.glAccountId === aiGl ? "" : invoice.glAccountId) || vGl,
      taxCodeId: (invoice.taxCodeId === aiTax ? "" : invoice.taxCodeId) || vTax,
    };
    setInvoice(merged);
    setFieldErrors(getInitialFieldErrors(merged));
    const dropAiGl = <T extends { glAccountId?: string | null }>(row: T): T => (aiGl && row.glAccountId === aiGl ? { ...row, glAccountId: "" } : row);
    // The vendor's GL/tax may only just have become known — carry them down
    // to any line that doesn't have its own yet.
    setLineItems((prev) =>
      withLineDefaults(
        prev.map((item) => ({ ...dropAiGl(item), taxCodeId: aiTax && item.taxCodeId === aiTax ? null : item.taxCodeId })),
        merged.glAccountId,
        merged.taxCodeId,
      ),
    );
    setExtraCharges((prev) => withGlDefaults(prev.map(dropAiGl), merged.glAccountId));
    setDiscounts((prev) => withGlDefaults(prev.map(dropAiGl), merged.glAccountId));
    if (aiGl || aiTax) setAiFilled((prev) => (prev ? { gl: aiGl ? undefined : prev.gl, tax: aiTax ? undefined : prev.tax } : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVendor, createdVendor]);

  // Every user edit goes through these, never the raw setters, so the reset
  // effect above can tell an edited form from an untouched one.
  const editInvoice: typeof setInvoice = (value) => {
    userEditedRef.current = true;
    setInvoice(value);
  };
  const editLineItems: typeof setLineItems = (value) => {
    userEditedRef.current = true;
    setLineItems(value);
  };
  const editExtraCharges: typeof setExtraCharges = (value) => {
    userEditedRef.current = true;
    setExtraCharges(value);
  };
  const editDiscounts: typeof setDiscounts = (value) => {
    userEditedRef.current = true;
    setDiscounts(value);
  };
  // Unticking clears the rows so hidden rows never count in the total or post.
  const toggleSection = async (
    checked: boolean,
    rowCount: number,
    label: string,
    setShown: (value: boolean) => void,
    clearRows: () => void,
  ) => {
    userEditedRef.current = true;
    if (!checked && rowCount > 0) {
      const confirmed = await confirmDialog({
        title: `Remove ${label}?`,
        message: `The ${rowCount} ${label} row${rowCount === 1 ? "" : "s"} on this invoice will be removed.`,
        confirmLabel: "Remove",
        tone: "destructive",
      });
      if (!confirmed) return;
      clearRows();
    }
    setShown(checked);
  };
  const editPrepayment = (patch: Partial<{ start: string; end: string; on: boolean }>) => {
    userEditedRef.current = true;
    setPrepayment((prev) => ({ ...prev, ...patch }));
    // A prepayment and a fixed asset exclude each other.
    if (patch.on === true) setFixedAssetChoice(false);
    setFieldErrors((prev) => {
      if (!prev.servicePeriod) return prev;
      const updated = { ...prev };
      delete updated.servicePeriod;
      return updated;
    });
  };

  const updateField = (key: keyof NormalizedInvoiceData, value: string) => {
    editInvoice((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const updated = { ...prev };
      delete updated[key];
      return updated;
    });
  };

  const updateLineItem = (index: number, key: "description" | "quantity" | "unitPrice", value: string) => {
    editLineItems((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item;
        if (key === "description") return { ...item, description: value };
        const updated = { ...item, [key]: Number(value) || 0 };
        // Amount is always quantity × unit price — never independently typed
        // or trusted from the raw extraction, which can disagree with it
        // (the LLM's own "amount" field is a separate guess that doesn't
        // always match qty×unitPrice).
        return { ...updated, amount: computeLineItemAmount(updated.quantity, updated.unitPrice) };
      }),
    );
  };

  const updateLineItemGlAccount = (index: number, glAccountId: string) => {
    editLineItems((prev) => prev.map((item, i) => (i === index ? { ...item, glAccountId: glAccountId || undefined } : item)));
  };

  // "" = inherit the invoice-level (vendor) tax code.
  const updateLineItemTaxCode = (index: number, taxCodeIdValue: string) => {
    editLineItems((prev) => prev.map((item, i) => (i === index ? { ...item, taxCodeId: taxCodeIdValue || null } : item)));
  };

  const addLineItem = () => {
    editLineItems((prev) => [
      ...prev,
      ...withLineDefaults(
        [{ description: "", quantity: 1, unitPrice: 0, amount: 0 }],
        cleanValue(invoice.glAccountId),
        cleanValue(invoice.taxCodeId),
      ),
    ]);
  };

  const duplicateLineItem = (index: number) => {
    editLineItems((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, { ...prev[index] });
      return next;
    });
  };

  const removeLineItem = (index: number) => {
    editLineItems((prev) => prev.filter((_, i) => i !== index));
  };

  const updateExtraChargeDescription = (index: number, value: string) => {
    editExtraCharges((prev) => prev.map((c, i) => (i === index ? { ...c, description: value } : c)));
  };

  const updateExtraChargeAmount = (index: number, value: string) => {
    editExtraCharges((prev) => prev.map((c, i) => (i === index ? { ...c, amount: Number(value) || 0 } : c)));
  };

  const updateExtraChargeGlAccount = (index: number, glAccountId: string) => {
    editExtraCharges((prev) => prev.map((c, i) => (i === index ? { ...c, glAccountId: glAccountId || null } : c)));
  };

  const addExtraCharge = () => {
    // Defaults to the invoice-level GL (same starting point as a new line
    // item), editable per-charge from there.
    editExtraCharges((prev) => [...prev, { description: "", amount: 0, taxCodeId: null, glAccountId: cleanValue(invoice.glAccountId) || null }]);
  };

  const duplicateExtraCharge = (index: number) => {
    editExtraCharges((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, { ...prev[index] });
      return next;
    });
  };

  const removeExtraCharge = (index: number) => {
    editExtraCharges((prev) => prev.filter((_, i) => i !== index));
  };

  const updateDiscountDescription = (index: number, value: string) => {
    editDiscounts((prev) => prev.map((d, i) => (i === index ? { ...d, description: value } : d)));
  };

  const updateDiscountAmount = (index: number, value: string) => {
    // Always stored/sent as a positive magnitude — see the Discount type comment.
    editDiscounts((prev) => prev.map((d, i) => (i === index ? { ...d, amount: Math.abs(Number(value) || 0) } : d)));
  };

  const updateDiscountGlAccount = (index: number, glAccountId: string) => {
    editDiscounts((prev) => prev.map((d, i) => (i === index ? { ...d, glAccountId: glAccountId || null } : d)));
  };

  const updateDiscountTaxCode = (index: number, taxCodeIdValue: string) => {
    editDiscounts((prev) => prev.map((d, i) => (i === index ? { ...d, taxCodeId: taxCodeIdValue || null } : d)));
  };

  const addDiscount = () => {
    editDiscounts((prev) => [
      ...prev,
      { description: "", amount: 0, taxCodeId: null, glAccountId: cleanValue(invoice.glAccountId) || null },
    ]);
  };

  const duplicateDiscount = (index: number) => {
    editDiscounts((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, { ...prev[index] });
      return next;
    });
  };

  const removeDiscount = (index: number) => {
    editDiscounts((prev) => prev.filter((_, i) => i !== index));
  };

  // ── Final amount: always computed, never independently typed ───────────
  // QuickBooks has no separate "total" input on a Bill — its total is always
  // the sum of the Line entries buildBillPayload (backend) posts, and those
  // lines come from the line items. So the pre-tax base can only ever
  // legitimately be the line items' own sum — never amountBeforeTax as a
  // fallback, since that's a separately-extracted guess that can disagree
  // with the line items. With no line items at all there is nothing to base
  // a real Bill on yet, so the base is 0 rather than silently trusting an
  // unrelated field.
  const hasLineItemsForTotal = lineItems.length > 0;
  const lineItemsSum = useMemo(
    () => parseFloat(lineItems.reduce((s, item) => s + (Number(item.amount) || 0), 0).toFixed(2)),
    [lineItems],
  );
  // Pulled out of computedTotal so the Financial Summary can display them as
  // their own rows, not just fold silently into the Total.
  const extraChargesSum = useMemo(
    () => parseFloat(extraCharges.reduce((s, c) => s + (Number(c.amount) || 0), 0).toFixed(2)),
    [extraCharges],
  );
  const discountsSum = useMemo(
    () => parseFloat(discounts.reduce((s, d) => s + (Number(d.amount) || 0), 0).toFixed(2)),
    [discounts],
  );
  // Tax is computed from line items × their QuickBooks tax-code rates (see
  // computeLineItemsTax) — no longer the AI-extracted taxAmount, which is
  // exactly as fragile as the extracted total (a missed line or value throws
  // it off). invoice.taxAmount is left untouched as the extracted reference.
  const taxCodeById = useMemo(() => new Map(taxCodes.map((code) => [getTaxCodeId(code), code])), [taxCodes]);
  const lineItemsTax = useMemo(
    () => computeLineItemsTax(lineItems, cleanValue(invoice.taxCodeId), taxCodeById, discounts),
    [lineItems, invoice.taxCodeId, taxCodeById, discounts],
  );
  // An expense claim repays what the employee paid: with no tax code on the
  // invoice or any line, approving it adds the receipt's scanned tax as a line
  // of its own (the backend's planBillLines taxLeftOut / anyLineTaxed). Count
  // it here too, so the total doesn't read short by the tax — and a Save
  // doesn't cut the claim by it. A line coded 0%/exempt is "taxed" there, so
  // it isn't here either.
  const isClaimReceipt = Boolean(invoiceObject?.expenseClaimId || invoiceObject?.claimReceipt);
  // Fixed asset: driven by the GL account's month-end tags. Claim receipts are
  // billed through their claim and never are one; without the tags (loading,
  // or a contributor the month-end API refuses) there's no switch, and the
  // API's own GL rule decides at post.
  const faTags = useFixedAssetTags(!isClaimReceipt && !!qbConnectionId);
  const glFaCost = faTags.faCostIds.has(cleanValue(invoice.glAccountId));
  const fixedAssetOn =
    faTags.ready &&
    !isClaimReceipt &&
    fixedAssetSwitchOn({
      choice: fixedAssetChoice,
      stored: invoiceObject?.extractedData?.isFixedAsset,
      storedGlFaCost: faTags.faCostIds.has(cleanValue(invoiceObject?.extractedData?.glAccountId)),
      glFaCost,
      detection: faTags.detection,
      posted: !isPendingReview,
      mixed: [...lineItems, ...extraCharges, ...discounts].some(
        (l) => cleanValue(l.glAccountId) && cleanValue(l.glAccountId) !== cleanValue(invoice.glAccountId)
      ),
    });
  // A fixed asset is never also a prepayment.
  const prepaymentOn = fixedAssetOn ? false : prepayment.on;
  const prepaymentRelevant = showTreatments || prepaymentOn === true || !!invoiceObject?.prepaymentDetected;
  const faRelevant = showTreatments || fixedAssetOn || glFaCost || !!invoiceObject?.fixedAssetDetected || !!invoiceObject?.fixedAssetSuggested;
  const editFixedAsset = (on: boolean) => {
    userEditedRef.current = true;
    setFixedAssetChoice(on);
    if (on) setPrepayment((prev) => ({ ...prev, on: false }));
    // Auto-fill: an asset's bill goes to a fixed-asset account — pick one when
    // the GL isn't (the user can change it above); undo puts the old GL back.
    const firstFaCost = [...faTags.faCostIds][0];
    if (on && !glFaCost && firstFaCost) {
      glBeforeAssetRef.current = cleanValue(invoice.glAccountId) || null;
      applyGlAccount({ qbAccountId: firstFaCost });
    } else if (!on && glBeforeAssetRef.current) {
      applyGlAccount({ qbAccountId: glBeforeAssetRef.current });
      glBeforeAssetRef.current = null;
    }
    setFieldErrors((prev) => {
      if (!prev.glAccountId) return prev;
      const updated = { ...prev };
      delete updated.glAccountId;
      return updated;
    });
  };
  const scannedTax = Number(invoiceObject?.extractedData?.taxAmount) || 0;
  const anyTaxCode = !!cleanValue(invoice.taxCodeId) || lineItems.some((item) => !!item.taxCodeId);
  // Tax-inclusive line items (e.g. VAT receipts) already add up to the total —
  // the tax is inside them, so it isn't added again (same rule as the backend).
  const scannedTotal = Number(invoiceObject?.extractedData?.totalAmount) || 0;
  const linesNet = lineItemsSum + extraChargesSum - discountsSum;
  const linesAlreadyGross = lineItems.length > 0 && scannedTotal > 0 && Math.abs(linesNet - scannedTotal) <= 0.01;
  const taxAddedAsLine = isClaimReceipt && !anyTaxCode && scannedTax > 0 && !linesAlreadyGross;
  const computedTax = taxAddedAsLine ? scannedTax : lineItemsTax.tax;

  // Flags the invoice-level GL/tax dropdowns as "mixed" when line items don't
  // all resolve to the same effective code (a line's own override, else the
  // invoice-level default) — since selecting a value there overwrites every
  // line, the field showing one specific code as if it applied everywhere
  // would be misleading while lines actually differ.
  // GL covers extra charges and discounts too — the invoice-level GL
  // dropdown overwrites those as well (see applyGlAccount).
  const glAccountsMixedAcrossLines = useMemo(() => {
    const rows = [...lineItems, ...extraCharges, ...discounts];
    if (rows.length < 2) return false;
    const ids = new Set(rows.map((row) => row.glAccountId || cleanValue(invoice.glAccountId)));
    return ids.size > 1;
  }, [lineItems, extraCharges, discounts, invoice.glAccountId]);
  const taxCodesMixedAcrossLines = useMemo(() => {
    if (lineItems.length < 2) return false;
    const ids = new Set(lineItems.map((item) => item.taxCodeId || cleanValue(invoice.taxCodeId)));
    return ids.size > 1;
  }, [lineItems, invoice.taxCodeId]);

  const computedTotal = useMemo(() => {
    const preTaxBase = hasLineItemsForTotal ? lineItemsSum : 0;
    // Never below 0 — e.g. discounts larger than everything else. A Bill
    // can't have a negative total.
    return Math.max(0, parseFloat((preTaxBase + computedTax + extraChargesSum - discountsSum).toFixed(2)));
  }, [hasLineItemsForTotal, lineItemsSum, computedTax, extraChargesSum, discountsSum]);

  // The AI's own extracted grand total, frozen at load — kept only as a
  // reference to compare against computedTotal (both tax-inclusive, so this
  // is the correct apples-to-apples pairing), never sent anywhere.
  //
  // NOT a useState(() => ...) lazy initializer — that runs on this
  // component's very FIRST render, which happens before invoiceObject has
  // loaded (getInvoiceDetails is dispatched in a separate effect and
  // resolves later), so it would freeze at 0 forever and totalMismatch would
  // never fire. Captured instead the first time real data actually arrives,
  // and reset back to null when invoiceId itself changes (the invoiceId-only
  // effect below) — but NOT on every invoiceObject update, since a Save
  // re-fetches the same invoice and would otherwise re-freeze this to
  // whatever we ourselves just posted, defeating its purpose as a reference.
  useEffect(() => {
    if (originalExtractedTotal === null && invoiceObject?.extractedData?.totalAmount != null) {
      setOriginalExtractedTotal(Number(invoiceObject.extractedData.totalAmount) || 0);
    }
  }, [invoiceObject, originalExtractedTotal]);
  const totalMismatch =
    originalExtractedTotal !== null &&
    originalExtractedTotal > 0 &&
    Math.abs(computedTotal - originalExtractedTotal) > 0.01;

  // Keeps invoice.totalAfterTax (what's displayed and what buildExtractedDataPayload
  // sends) always equal to computedTotal, for every mutation (line items
  // included — a real gap the old per-handler recalculate calls had).
  useEffect(() => {
    setInvoice((prev) => {
      const nextValue = String(computedTotal);
      return prev.totalAfterTax === nextValue ? prev : { ...prev, totalAfterTax: nextValue };
    });
    setFieldErrors((prev) => {
      if (!prev.totalAfterTax) return prev;
      const updated = { ...prev };
      delete updated.totalAfterTax;
      return updated;
    });
  }, [computedTotal]);

  // Before Tax is always the line items' own sum once line items exist —
  // same reasoning as Amount (qty × unit price) and Total above: line items
  // are the source of truth, so nothing independently typed here should be
  // able to drift away from what they actually add up to.
  //
  // Without line items there's nothing to derive it from — BUT that "no
  // line items" state means two different things depending on how it was
  // reached: an invoice that never had any (nothing to sync, leave whatever
  // was extracted/typed alone) vs. one where the user just deleted the last
  // remaining line item (Before Tax should follow them back down to 0, not
  // stay stuck at whatever it last synced to). hadLineItemsRef tells the two
  // apart.
  useEffect(() => {
    if (hasLineItemsForTotal) {
      hadLineItemsRef.current = true;
    } else if (!hadLineItemsRef.current) {
      return;
    }
    setInvoice((prev) => {
      const nextValue = String(lineItemsSum);
      return prev.amountBeforeTax === nextValue ? prev : { ...prev, amountBeforeTax: nextValue };
    });
    setFieldErrors((prev) => {
      if (!prev.amountBeforeTax) return prev;
      const updated = { ...prev };
      delete updated.amountBeforeTax;
      return updated;
    });
  }, [hasLineItemsForTotal, lineItemsSum]);

  const resolvedGlAccountName = useMemo(
    () => glAccounts.find((acc) => acc.qbAccountId === invoice.glAccountId)?.name || "",
    [glAccounts, invoice.glAccountId],
  );

  // Smart Suggestions: the top 3 GL accounts for this vendor (or, for a new
  // vendor, from similar past items, then the AI's picks when those are weak).
  const suggestions = useInvoiceSuggestions({
    invoiceId,
    vendorId: selectedVendor?._id || invoiceObject?.vendor?.vendorDbId || "",
    vendorName: invoice.vendor || "",
    lines: lineItems.map((l) => l.description ?? ""),
    amount: scannedTotal || null,
    currency: invoiceObject?.extractedData?.currency ?? null,
    glAccounts,
  });
  // AI prefill (the bank screen's aiPrefill switch): an untouched pending
  // invoice with no GL gets the top pick, its tax from prefillTaxCode (never the AI's own).
  const topPick = suggestions.picks[0];
  useEffect(() => {
    if (!isPendingReview || isClaimReceipt || !suggestions.aiPrefill || suggestions.mode === "off") return;
    if (!topPick || formSource !== invoiceObject || userEditedRef.current || cleanValue(invoice.glAccountId)) return;
    // Rows already coded by hand: a filled invoice GL would apply to none of them.
    if ([...lineItems, ...extraCharges, ...discounts].some((row) => row.glAccountId)) return;
    const gl = topPick.pick.glAccountId;
    // A line's own tax code is a person's: an equal invoice tax would get it stripped on Save (withoutAiFill).
    const tax = cleanValue(invoice.taxCodeId) || lineItems.some((l) => cleanValue(l.taxCodeId))
      ? null
      : prefillTaxCode({
          vendorTaxCodeId: topPick.pick.taxCodeId || selectedVendor?.taxCodeId || createdVendor?.taxCodeId,
          similarTaxCodes: topPick.pick.taxVotes,
        });
    const taxCodeId = tax?.taxCodeId ?? cleanValue(invoice.taxCodeId);
    // Raw setters: the form still counts as untouched.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot prefill once the suggestions load, guarded by the checks above
    setInvoice((prev) => ({ ...prev, glAccountId: gl, taxCodeId }));
    setLineItems((prev) => withLineDefaults(prev, gl, taxCodeId));
    setExtraCharges((prev) => withGlDefaults(prev, gl));
    setDiscounts((prev) => withGlDefaults(prev, gl));
    setFieldErrors((prev) => {
      if (!prev.glAccountId) return prev;
      const updated = { ...prev };
      delete updated.glAccountId;
      return updated;
    });
    setAiFilled({
      gl: { id: gl, reason: topPick.reason },
      ...(tax
        ? { tax: { id: tax.taxCodeId, reason: tax.source === "vendor" ? "The vendor's saved tax code." : "The tax code your similar posted items agree on." } }
        : {}),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPendingReview, isClaimReceipt, suggestions.aiPrefill, suggestions.mode, topPick, formSource, invoiceObject, invoice.glAccountId]);

  const resolvedTaxCodeName = useMemo(() => {
    const match = taxCodes.find((code) => getTaxCodeId(code) === invoice.taxCodeId);
    return match ? getTaxCodeLabel(match) : "";
  }, [taxCodes, invoice.taxCodeId]);

  // Label reflects the actual codes applied, not a back-derived tax÷base ratio.
  // Tax rows come straight from the QuickBooks rates actually charged (see
  // computeLineItemsTax's breakdown) — e.g. "GST (ITC) · 5%" and
  // "PST (BC) Purchase · 7%" as separate rows, the way invoices print them.
  const taxBreakdown = lineItemsTax.breakdown;
  const taxRateRowLabel = (entry: { name: string; rate: number }) => `${entry.name} · ${formatTaxRate(entry.rate)}`;
  const taxTotalRowLabel = taxAddedAsLine
    ? "Tax (as scanned)"
    : taxBreakdown.length === 1 ? `Tax · ${taxRateRowLabel(taxBreakdown[0])}` : taxBreakdown.length > 1 ? "Total Tax" : "Tax (0%)";
  // Before Tax is now always kept in sync with the line items' own sum (see
  // the effect above), so the only independent thing left to cross-check is
  // the computed total against what the scanned invoice itself says its
  // total is (totalMismatch above).
  const isBalanced = !totalMismatch;

  const previewUrl = invoiceObject?.file?.s3Url || (invoiceObject as unknown as { s3Url?: string })?.s3Url;
  const previewMimeType = invoiceObject?.file?.mimeType || "";
  const isPdf = previewMimeType.includes("pdf") || (previewUrl ?? "").toLowerCase().includes(".pdf");
  const driveFileUrl = invoiceObject?.googleDrive?.fileUrl;
  const oneDriveFileUrl = invoiceObject?.oneDrive?.fileUrl;
  const previewHref = previewUrl
    ? `/invoices/preview?url=${encodeURIComponent(previewUrl)}&mimeType=${encodeURIComponent(previewMimeType)}`
    : null;

  const handlePrint = () => {
    if (!previewUrl) return;
    const win = window.open(previewUrl, "_blank");
    if (win) {
      window.setTimeout(() => {
        try {
          win.print();
        } catch {
          // Cross-origin viewer may not accept a print() call this way —
          // the tab is still open for the user to print manually.
        }
      }, 800);
    }
  };

  const handleVendorSelect = (vendorId: string) => {
    const vendor = vendors.find((v) => v._id === vendorId);
    if (!vendor) return;
    updateField("vendor", vendor.displayName);
    dispatch(
      setSelectedVendor({
        forInvoiceId: invoiceId,
        _id: vendor._id,
        displayName: vendor.displayName,
        qbVendorId: vendor.qbVendorId,
        email: null,
        phone: null,
        address: null,
        glAccountId: vendor.glAccountId ?? null,
        taxCodeId: vendor.taxCodeId ?? null,
      }),
    );
  };

  // Same overwrite-all-lines rule as applyGlAccount below.
  const handleTaxCodeSelect = (nextTaxCodeId: string) => {
    setAiFilled((prev) => (prev?.tax ? { ...prev, tax: undefined } : prev));
    updateField("taxCodeId", nextTaxCodeId);
    editLineItems((prev) => prev.map((item) => ({ ...item, taxCodeId: nextTaxCodeId || null })));
  };

  const applyGlAccount = (account: { qbAccountId: string }) => {
    setAiFilled((prev) => (prev?.gl ? { ...prev, gl: undefined } : prev));
    editInvoice((prev) => ({ ...prev, glAccountId: account.qbAccountId }));
    // Invoice-level GL is the default for every line — changing it
    // deliberately overwrites all lines, including ones changed by hand.
    editLineItems((prev) => prev.map((item) => ({ ...item, glAccountId: account.qbAccountId })));
    editExtraCharges((prev) => prev.map((charge) => ({ ...charge, glAccountId: account.qbAccountId })));
    editDiscounts((prev) => prev.map((discount) => ({ ...discount, glAccountId: account.qbAccountId })));
    setFieldErrors((prev) => {
      if (!prev.glAccountId) return prev;
      const updated = { ...prev };
      delete updated.glAccountId;
      return updated;
    });
  };

  const handleGlAccountSelect = (qbAccountId: string) => {
    const account = glAccounts.find((acc) => acc.qbAccountId === qbAccountId);
    if (account) applyGlAccount(account);
  };

  // A GL pick from the list or a review issue's 'Use <pick>'.
  const applyGlPick = (id: string) => {
    if (!id) return;
    handleGlAccountSelect(id);
    // Only the vendor's own default brings a tax code (its saved one); learned picks carry none (18 Nov).
    const tax = suggestions.picks.find((p) => p.pick.glAccountId === id)?.pick.taxCodeId;
    if (tax && !invoice.taxCodeId) handleTaxCodeSelect(tax);
  };

  // Same wait-a-frame as handlePrimaryAction; focusing a combobox input also opens its list.
  const goToField = (key: string) => {
    requestAnimationFrame(() => {
      const el = document.getElementById(`field-${key}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      const target = el?.querySelector<HTMLElement>("input,select,textarea,button");
      // An InlineEditField shows an "Edit …" button until clicked into: open it, so the
      // field is ready to type in (a focused button showed no ring after a mouse click).
      if (target?.tagName === "BUTTON" && target.getAttribute("aria-label")?.startsWith("Edit ")) target.click();
      else target?.focus({ preventScroll: true });
    });
  };


  const validateQuickBooksFields = (): Record<string, string> => {
    const errors: Record<string, string> = {};
    if (!cleanValue(invoice.vendor)) errors.vendor = "Vendor name is required";
    if (!cleanValue(invoice.currency)) errors.currency = "Currency is required";
    // A shop receipt often has no number, and a claim receipt is billed on
    // the claim's own bill — it only needs one to be posted on its own.
    if (!cleanValue(invoice.invoiceNumber) && !isClaimReceipt) errors.invoiceNumber = "Invoice number is required";
    if (!cleanValue(invoice.amountBeforeTax)) errors.amountBeforeTax = "Amount before tax is required";
    if (!cleanValue(invoice.totalAfterTax)) errors.totalAfterTax = "Total amount is required";
    // Satisfied by the invoice-level GL, or by every row carrying its own.
    const glRows = [...lineItems, ...extraCharges, ...discounts];
    const everyRowHasGl = glRows.length > 0 && glRows.every((row) => row.glAccountId);
    // A claim receipt can be saved uncoded — whoever approves the claim picks
    // the GL account (approving refuses until every receipt has one).
    if (!cleanValue(invoice.glAccountId) && !everyRowHasGl && !isClaimReceipt) errors.glAccountId = "GL account is required";
    // A prepayment's whole release schedule hangs on its service period.
    const periodError = isClaimReceipt ? "" : prepaymentError(prepaymentOn === true, prepayment.start, prepayment.end);
    if (periodError) errors.servicePeriod = periodError;
    // The API refuses a fixed asset on any other GL (WRONG_ACCOUNT_TYPE).
    if (fixedAssetOn && !glFaCost) errors.glAccountId = "A fixed asset must be coded to a fixed-asset account.";
    return errors;
  };

  // An expense claim receipt is billed by its claim — the backend refuses
  // posting or rejecting it on its own (CLAIM_RECEIPT / RECEIPT_ON_CLAIM).
  const onExpenseClaim = isClaimReceipt;
  const isPostDisabled = posting || rejecting || onExpenseClaim || (vendorResolutionRequired && !vendorIsResolved);
  const isRejectDisabled = posting || rejecting || onExpenseClaim;
  const isSaveDisabled = updatingExtractedData || posting || rejecting;

  const buildExtractedDataPayload = () => ({
    currency: cleanValue(invoice.currency),
    invoiceNumber: cleanValue(invoice.invoiceNumber),
    invoiceDate: cleanValue(invoice.invoiceDate) || null,
    dueDate: cleanValue(invoice.dueDate) || null,
    amountBeforeTax: Number(invoice.amountBeforeTax) || 0,
    // Straight from the computed values rather than their synced copies on
    // `invoice` — what's shown on screen is exactly what gets saved/posted.
    // A claim receipt with tax-inclusive lines keeps its scanned tax (it's
    // inside the lines, so the total is unchanged and nothing is added twice).
    taxAmount: isClaimReceipt && linesAlreadyGross && !anyTaxCode ? scannedTax : computedTax,
    totalAmount: computedTotal,
    lineItems,
    // Extra charges are always non-taxable (backend posts them as NON) —
    // clear any tax code left over from before that rule.
    extraCharges: extraCharges.map((charge) => ({ ...charge, taxCodeId: null })),
    discounts,
    description: cleanValue(invoice.itemDescriptionsText) || null,
    vendorAddress: cleanValue(invoice.vendorAddress) || null,
    bankingDetails: cleanValue(invoice.vendorBankDetails) || null,
    glAccountId: cleanValue(invoice.glAccountId) || null,
    taxCodeId: cleanValue(invoice.taxCodeId) || null,
    servicePeriodStart: prepayment.start || null,
    servicePeriodEnd: prepayment.end || null,
    // Claim receipts are billed to the employee on the claim, never prepaid.
    isPrepayment: isClaimReceipt ? null : prepaymentOn,
    // Always a real boolean when the switch is shown, so the API follows it
    // rather than its GL rule; omitted (GL rule) when it isn't.
    ...(isClaimReceipt ? { isFixedAsset: false } : faTags.ready ? { isFixedAsset: fixedAssetOn } : {}),
  });

  const handleReject = async () => {
    const confirmed = await confirmDialog({
      title: "Reject this invoice?",
      message: "It will be permanently moved to the Failed section and cannot be undone.",
      confirmLabel: "Reject",
      tone: "destructive",
    });
    if (!confirmed) return;

    const result = await dispatch(rejectInvoice({ invoiceId }));
    if (rejectInvoice.fulfilled.match(result)) {
      showToast("The invoice has been moved to the Failed section.", "success");
      router.push("/invoices?type=pending");
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(typeof payload === "string" ? payload : payload?.message || "Failed to reject the invoice.", "error");
    }
  };

  const submitToQuickBooks = async () => {
    const vendorId = selectedVendor?._id || selectedVendor?.qbVendorId || invoiceObject?.vendor?.vendorDbId || "";

    if (!vendorId) {
      showToast("Could not find vendor ID. Please resolve the vendor first.", "error");
      return;
    }

    const result = await dispatch(
      postInvoiceToQuickBooks({
        invoiceId,
        vendorId,
        extractedData: { vendorName: cleanValue(invoice.vendor), ...buildExtractedDataPayload() },
      }),
    );

    if (postInvoiceToQuickBooks.fulfilled.match(result)) {
      showToast(`Invoice posted to ${provider.name} successfully.`, "success");
      router.push("/invoices?type=pending");
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(
        typeof payload === "string" ? payload : payload?.message || `Failed to post invoice to ${provider.name}.`,
        "error",
      );
    }
  };

  const handlePrimaryAction = async () => {
    const errors = validateQuickBooksFields();
    const errorKeys = Object.keys(errors);
    if (errorKeys.length > 0) {
      setFieldErrors(errors);
      showToast(errors[errorKeys[0]] || "Please fill in the required fields.", "error");
      // The target field may live inside a section that defaults closed
      // (Financial Summary/Vendor Details) — forceOpen re-renders it open on
      // the same tick, so wait a frame for that DOM update before scrolling.
      requestAnimationFrame(() => {
        document.getElementById(`field-${errorKeys[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    if (vendorResolutionRequired && !vendorIsResolved) {
      const confirmed = await confirmDialog({
        title: "Vendor not registered",
        message: `This vendor is not registered in ${provider.name}. Resolve the vendor now?`,
        confirmLabel: "Resolve vendor",
      });
      if (confirmed) setVendorDialogOpen(true);
      return;
    }

    // Duplicate-invoice warning — see submitToQuickBooks's sibling in
    // InvoiceReviewContent.tsx (v1) for the full rationale (QuickBooks
    // rejects duplicate invoice numbers per vendor; the scan pipeline isn't
    // transactional).
    let candidates = allInvoices;
    try {
      const refreshed = await dispatch(getInvoices());
      if (getInvoices.fulfilled.match(refreshed) && Array.isArray(refreshed.payload)) {
        candidates = refreshed.payload as typeof allInvoices;
      }
    } catch {
      // keep the cached list
    }

    const sameNumberForVendor = (inv: (typeof allInvoices)[number]) =>
      inv._id !== invoiceId &&
      Boolean(inv.quickbooks?.billId) &&
      String(inv.extractedData?.vendorName ?? "").trim().toLowerCase() ===
        String(invoice.vendor ?? "").trim().toLowerCase() &&
      String(inv.extractedData?.invoiceNumber ?? "").trim().toLowerCase() ===
        String(invoice.invoiceNumber ?? "").trim().toLowerCase() &&
      String(invoice.invoiceNumber ?? "").trim() !== "";

    const existingBill = candidates.find(sameNumberForVendor);

    if (existingBill) {
      const confirmed = await confirmDialog({
        title: "Possible duplicate invoice",
        message:
          `Invoice #${invoice.invoiceNumber} for ${invoice.vendor} already exists in ${provider.name} as bill ` +
          `#${existingBill.quickbooks?.billId} (${formatDetailAmount(Number(existingBill.extractedData?.totalAmount))}).` +
          (Math.round(Number(existingBill.extractedData?.totalAmount) * 100) !==
          Math.round(Number(invoice.totalAfterTax) * 100)
            ? ` This one is ${formatDetailAmount(Number(invoice.totalAfterTax))}, so the amounts differ — check which is correct.`
            : "") +
          " Posting anyway may create a duplicate bill.",
        confirmLabel: "Post anyway",
        cancelLabel: "Cancel",
        tone: "destructive",
      });
      if (confirmed !== true) return;
      await submitToQuickBooks();
      return;
    }

    const confirmed = await confirmDialog({
      title: `Post to ${provider.name}?`,
      message: "Please verify all details are correct before confirming.",
      confirmLabel: "Post invoice",
    });
    if (confirmed === true) submitToQuickBooks();
  };

  // Real "save without posting" action for a pending invoice — patches
  // extractedData in place via the same thunk the edit-mode Save Changes
  // button below uses, without touching postedStatus, so the invoice stays
  // pending. Genuinely new relative to v1 (which only offered Reject/Post
  // for a pending invoice) but backed entirely by the existing thunk.
  const handleQuickSave = async () => {
    const errors = validateQuickBooksFields();
    const errorKeys = Object.keys(errors);
    if (errorKeys.length > 0) {
      setFieldErrors(errors);
      showToast(errors[errorKeys[0]] || "Please fill in the required fields.", "error");
      // The target field may live inside a section that defaults closed
      // (Financial Summary/Vendor Details) — forceOpen re-renders it open on
      // the same tick, so wait a frame for that DOM update before scrolling.
      requestAnimationFrame(() => {
        document.getElementById(`field-${errorKeys[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }

    const extractedData = withoutAiFill(buildExtractedDataPayload(), aiFilled);
    // A pending Save keeps the scan's tax and total: they're the reference the
    // mismatch warning, its fixes and the backend's catch-up check compare
    // against — storing the screen's computed ones (an untouched AI tax code,
    // or no code at all) made a wrong-amount bill pass and auto-post. Posting
    // stores the computed ones. Claim receipts are never posted from here, so
    // their Save stays the place a corrected amount is stored.
    const scanned = invoiceObject?.extractedData;
    if (!isClaimReceipt && scanned) {
      if (scanned.taxAmount != null) extractedData.taxAmount = Number(scanned.taxAmount) || 0;
      if (scanned.totalAmount != null) extractedData.totalAmount = Number(scanned.totalAmount) || 0;
    }
    // The untouched AI GL may have switched the fixed-asset flag on; keep the stored flag (the PATCH merges).
    if (aiFilled?.gl && fixedAssetChoice === null) delete extractedData.isFixedAsset;
    // The picked vendor is kept by Save too, not only by Post (N5). A claim receipt's bill goes to the claimant.
    const vendorId = !isClaimReceipt ? selectedVendor?._id : undefined;
    const result = await dispatch(updateInvoiceExtractedData({ invoiceId, extractedData, vendorId }));

    if (updateInvoiceExtractedData.fulfilled.match(result)) {
      if (onExpenseClaim) {
        // Edited from the claims page — go straight back there.
        showToast("Receipt saved.", "success");
        router.push(returnTo ?? "/reimbursements");
        return;
      }
      showToast("Draft saved.", "success");
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(typeof payload === "string" ? payload : payload?.message || "Failed to save changes.", "error");
    }
  };

  // Edit path for an already-posted (auto/manual) invoice, reached via the
  // detail page's pencil button — patches fields in place rather than
  // re-posting. Never sends vendorName (tied to the already-linked QB
  // vendor record).
  const handleSaveChanges = async () => {
    const errors = validateQuickBooksFields();
    const errorKeys = Object.keys(errors);
    if (errorKeys.length > 0) {
      setFieldErrors(errors);
      showToast(errors[errorKeys[0]] || "Please fill in the required fields.", "error");
      // The target field may live inside a section that defaults closed
      // (Financial Summary/Vendor Details) — forceOpen re-renders it open on
      // the same tick, so wait a frame for that DOM update before scrolling.
      requestAnimationFrame(() => {
        document.getElementById(`field-${errorKeys[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }

    const result = await dispatch(
      updateInvoiceExtractedData({ invoiceId, extractedData: buildExtractedDataPayload() }),
    );

    if (updateInvoiceExtractedData.fulfilled.match(result)) {
      showToast(`Invoice updated and synced to ${provider.name}.`, "success");
      router.push(`/invoices/${invoiceId}`);
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(typeof payload === "string" ? payload : payload?.message || "Failed to update invoice.", "error");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    // An explicit refresh means "show me the server's copy" — let the reset
    // effect apply it even over unsaved edits.
    userEditedRef.current = false;
    await dispatch(getInvoiceDetails(invoiceId));
    setRefreshing(false);
    setQuickActionsOpen(false);
    showToast("Invoice data refreshed.", "success");
  };

  if (!invoiceObject) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        {detailsFailed && !notFound ? (
          <p className="text-body-sm text-content-secondary">
            {typeof fetchError === "string" ? fetchError : "This invoice couldn't be loaded."}{" "}
            <button type="button" onClick={() => dispatch(getInvoiceDetails(invoiceId))} className="font-bold text-accent hover:underline">
              Try again
            </button>{" "}
            or{" "}
            <Link href="/invoices" className="font-bold text-accent hover:underline">
              go back to invoices
            </Link>
          </p>
        ) : (
          <Spinner size="md" />
        )}
      </div>
    );
  }

  const currencyForAmount = cleanValue(invoice.currency);
  const totalAmountDisplay = formatDetailAmount(invoice.totalAfterTax || null, currencyForAmount);

  // First error relevant to the Invoice Information section, in the order
  // its fields actually appear — shown on the accordion header itself so
  // it's visible even collapsed, instead of making the user expand the
  // section (and scroll past everything above it) just to discover there's
  // a problem. Field-validation errors take priority over "couldn't load
  // the dropdown options" errors, since fixing the field is the more
  // actionable of the two.
  const vendorInfoTopError =
    (vendorResolutionRequired && !vendorIsResolved ? "Vendor not resolved" : null) || fieldErrors.vendor || null;

  const invoiceInfoTopError =
    vendorInfoTopError ||
    fieldErrors.invoiceNumber ||
    fieldErrors.currency ||
    fieldErrors.glAccountId ||
    glAccountsErrorDisplay?.message ||
    taxCodesErrorDisplay?.message ||
    null;

  // Everything wrong with the invoice right now, listed in the hero card's
  // "Why this requires review" box. Computed live from the current form state
  // (not the stale fieldErrors snapshot) so each line disappears as it's fixed.
  // The backend's own reason leads, except a vendor reason once the vendor has
  // been resolved — it would be stale. A vendor reason also covers the
  // unresolved-vendor case, so that isn't repeated below.
  // Each line jumps to its field; some carry a one-click fix.
  // Vendor the invoice points at; see the vendor field below for why it must exist in `vendors`.
  const linkedVendorId = selectedVendor?._id || invoiceObject?.vendor?.vendorDbId || "";
  const linkedVendorExists = vendors.some((v) => v._id === linkedVendorId);
  const linkedVendorName = vendors.find((v) => v._id === linkedVendorId)?.displayName ?? "";
  // A vendor with exactly the scanned name, made since the scan (e.g. while posting a sibling invoice) —
  // the scan-time suggestions below don't know it, so it goes first and nothing offers to create it again.
  const scannedVendorKey = (invoice.vendor ?? "").trim().toLowerCase();
  const exactNameVendor = scannedVendorKey ? vendors.find((v) => v.displayName?.trim().toLowerCase() === scannedVendorKey) : undefined;
  // The API's similar vendors (ids, or docs on older rows), best first; only offered, the invoice stays pending.
  const suggestedMatches = (() => {
    if (!isPendingReview || linkedVendorExists) return [];
    const ids = new Set((invoiceObject.vendor?.suggestedVendors ?? []).map((s) => (typeof s === "string" ? s : s._id)));
    const similar = rankSuggestedVendors(invoice.vendor ?? "", vendors.filter((v) => ids.has(v._id) && v._id !== exactNameVendor?._id));
    return [...(exactNameVendor ? [exactNameVendor] : []), ...similar].slice(0, 3);
  })();
  const bestMatch = suggestedMatches[0];
  // Offered only (user default for #21): a Tax pick and a review issue; nothing changes until clicked.
  // Plain (not useMemo): this runs after the !invoiceObject early return.
  const lastTax = (() => {
    if (!isPendingReview || !linkedVendorExists) return null;
    const last = lastInvoiceTaxCode(allInvoices, { vendorId: linkedVendorId, vendorName: linkedVendorName, excludeId: invoiceId });
    const code = last && taxCodeById.get(last.taxCodeId);
    const current = effectiveTaxCode({ taxCodeId: cleanValue(invoice.taxCodeId) || null, lineItems });
    return code && last.taxCodeId !== current ? { ...last, label: getTaxCodeLabel(code), current } : null;
  })();
  // Why the totals differ, worked out from the scan; its fix shows on the issue and in the warning box.
  // Subtotal, charges and discounts come from the model's raw reading: a pending
  // Save keeps only the scanned tax and total, the rest is replaced by the screen's values.
  const scanned = scannedAmounts(invoiceObject);
  const invoiceTaxCode = taxCodeById.get(cleanValue(invoice.taxCodeId));
  const sumOf = (rows?: { amount?: number | null }[]) => (rows ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const mismatch =
    totalMismatch && originalExtractedTotal !== null
      ? explainTotalMismatch({
          gap: originalExtractedTotal - computedTotal,
          linesSum: lineItemsSum,
          computedTax,
          scannedTax,
          scannedSubtotal: Number(scanned?.amountBeforeTax) || 0,
          chargesSum: extraChargesSum,
          scannedChargesSum: sumOf(scanned?.extraCharges),
          discountsSum,
          scannedDiscountsSum: sumOf(scanned?.discounts),
          uncodedDiscountsSum: sumOf(discounts.filter((d) => !d.taxCodeId)),
          // Mixed per-line codes or an unsynced rate: the invoice-level code name would mislead.
          codeLabel: invoiceTaxCode && !taxCodesMixedAcrossLines && !lineItemsTax.hasUnknownRate ? taxCodeName(invoiceTaxCode) : "",
          currency: currencyForAmount,
        })
      : null;
  const breakdownNames = (scanned?.taxBreakdown ?? []).map((t) => t.description ?? "");
  const rateMatch = (rate?: number) => (rate === undefined ? null : taxCodeForRate(taxCodes, rate, breakdownNames));
  const rateCodeFound = mismatch?.cause === "tax" ? rateMatch(mismatch.rate) ?? rateMatch(mismatch.altRate) : null;
  // Never offer the code that's already set — clicking it changes nothing.
  const rateCode = rateCodeFound && getTaxCodeId(rateCodeFound) !== cleanValue(invoice.taxCodeId) ? rateCodeFound : null;
  // The code the lines are taxed with, for an uncoded discount (cause 'discountTax').
  const linesTaxCodeId = effectiveTaxCode({ taxCodeId: cleanValue(invoice.taxCodeId) || null, lineItems });
  // Creating the vendor starts from the GL/tax the person chose on the invoice, else the top pick's (#23).
  const newVendorPick = suggestions.picks[0];
  const ownGl = cleanValue(invoice.glAccountId) && !aiFilled?.gl ? cleanValue(invoice.glAccountId) : "";
  const pickGl = ownGl ? "" : (newVendorPick?.pick.glAccountId ?? "");
  const ownTax = cleanValue(invoice.taxCodeId) && !aiFilled?.tax ? cleanValue(invoice.taxCodeId) : "";
  const scannedRateBase = Number(scanned?.amountBeforeTax) || lineItemsSum;
  const scannedDiscounts = sumOf(scanned?.discounts);
  // Rate match only when one synced code fits (user default for #23/#24); tax after the discount first.
  const scannedRateCode =
    scannedTax > 0 && scannedRateBase > 0
      ? (scannedRateBase - scannedDiscounts > 0 ? rateMatch((scannedTax / (scannedRateBase - scannedDiscounts)) * 100) : null) ??
        rateMatch((scannedTax / scannedRateBase) * 100)
      : null;
  const voteTax = newVendorPick ? newVendorPick.pick.taxCodeId || prefillTaxCode({ similarTaxCodes: newVendorPick.pick.taxVotes })?.taxCodeId || "" : "";
  const pickTax = ownTax || !newVendorPick ? "" : voteTax || (scannedRateCode ? getTaxCodeId(scannedRateCode) : "");
  // With no GL pick, the only signed value is a rate-matched tax, which the pick's reason doesn't explain.
  const newVendorReason = !pickGl && pickTax && !voteTax ? "Matches the tax rate on the invoice" : newVendorPick?.reason ?? "";
  const mismatchFix: Pick<ReviewIssue, "onGo" | "action"> =
    mismatch?.cause === "tax"
      ? {
          onGo: () => goToField("taxCodeId"),
          action: rateCode ? { label: `Use ${getTaxCodeLabel(rateCode)}`, onClick: () => handleTaxCodeSelect(getTaxCodeId(rateCode)) } : undefined,
        }
      : mismatch?.cause === "discountTax"
        ? {
            onGo: () => setShowDiscounts(true),
            action: linesTaxCodeId
              ? {
                  label: "Tax the discount",
                  onClick: () => editDiscounts((prev) => prev.map((d) => (d.taxCodeId ? d : { ...d, taxCodeId: linesTaxCodeId }))),
                }
              : undefined,
          }
      : mismatch?.cause === "lines"
        ? { onGo: () => goToField("lineItems") }
        : mismatch?.cause === "charges"
          ? {
              action: {
                label: "Add back scanned charges",
                onClick: () => {
                  editExtraCharges(withGlDefaults(scanned?.extraCharges ?? [], cleanValue(invoice.glAccountId)));
                  setShowCharges(true);
                },
              },
            }
          : mismatch?.cause === "discounts"
            ? {
                action: {
                  label: "Add back scanned discount",
                  onClick: () => {
                    editDiscounts(withGlDefaults(scanned?.discounts ?? [], cleanValue(invoice.glAccountId)));
                    setShowDiscounts(true);
                  },
                },
              }
            : {};

  const reviewIssues: ReviewIssue[] = [];
  // The API's tax reason goes stale once the live totals match, like a resolved vendor reason.
  const staleTaxReason = isTaxMismatchReason(postingReason) && !totalMismatch;
  if (reasonDisplay?.message && !(vendorResolutionRequired && vendorIsResolved) && !staleTaxReason) {
    const scannedVendor = invoice.vendor?.trim() ?? "";
    // Same gate as the combobox's add row: only when no vendor is linked and none has this name yet.
    const canCreateVendor =
      vendorResolutionRequired &&
      !!scannedVendor &&
      !linkedVendorExists &&
      !vendors.some((v) => v.displayName?.trim().toLowerCase() === scannedVendor.toLowerCase());
    // eslint-disable-next-line react-hooks/refs -- handleVendorSelect touches a ref only when clicked, never during render
    reviewIssues.push({
      text: reasonDisplay.message,
      onGo: vendorResolutionRequired ? () => goToField("vendor") : undefined,
      action:
        vendorResolutionRequired && bestMatch
          ? { label: `Use ${bestMatch.displayName}`, onClick: () => handleVendorSelect(bestMatch._id) }
          : canCreateVendor
            ? { label: `Create “${scannedVendor}”`, onClick: () => goToField("vendor") }
            : undefined,
    });
  }
  if (!cleanValue(invoice.vendor)) reviewIssues.push({ text: "Vendor name is missing.", onGo: () => goToField("vendor") });
  const numberConflict = isPendingReview
    ? patternConflict(patternIndex, {
        number: cleanValue(invoice.invoiceNumber),
        vendorId: linkedVendorExists ? linkedVendorId : undefined,
        vendorName: linkedVendorName || invoice.vendor?.trim() || "",
        excludeId: invoiceId,
      })
    : null;
  if (numberConflict) {
    const owner = numberConflict.vendorId
      ? vendors.find((v) => v._id === numberConflict.vendorId)
      : vendors.find((v) => sameVendorName(v.displayName ?? "", numberConflict.vendorName));
    // eslint-disable-next-line react-hooks/refs -- handleVendorSelect touches a ref only when clicked, never during render
    reviewIssues.push({
      text: patternConflictText(cleanValue(invoice.invoiceNumber), numberConflict.numbers, owner?.displayName || numberConflict.vendorName),
      tone: "warning",
      onGo: () => goToField("vendor"),
      action: owner ? { label: `Use ${owner.displayName}`, onClick: () => handleVendorSelect(owner._id) } : undefined,
    });
  }
  const companyName = activeConnection?.name;
  const billTo = invoiceObject?.extractedData?.billToName?.trim();
  if (isPendingReview && !isClaimReceipt && billTo && billToMismatch(billTo, companyName)) {
    reviewIssues.push({ text: `Billed to “${billTo}”, not ${companyName}. Check this invoice belongs to this company.`, tone: "warning" });
  }
  if (!cleanValue(invoice.invoiceNumber)) reviewIssues.push({ text: "Invoice number is missing.", onGo: () => goToField("invoiceNumber") });
  if (!cleanValue(invoice.currency)) reviewIssues.push({ text: "Currency is missing.", onGo: () => goToField("currency") });
  if (!cleanValue(invoice.glAccountId)) {
    // Same filter as the GL list: a fixed asset takes a fixed-asset account only.
    const topGl = topPick && glAccounts.find((a) => a.qbAccountId === topPick.pick.glAccountId && (!fixedAssetOn || faTags.faCostIds.has(a.qbAccountId)));
    // eslint-disable-next-line react-hooks/refs -- applyGlPick touches a ref only when clicked, never during render
    reviewIssues.push({
      text: "GL account is missing. Select one under Invoice Information.",
      onGo: () => goToField("glAccountId"),
      action: topGl ? { label: `Use ${topGl.name}`, onClick: () => applyGlPick(topGl.qbAccountId) } : undefined,
    });
  }
  if (!cleanValue(invoice.taxCodeId)) reviewIssues.push({ text: "Tax code is not selected.", onGo: () => goToField("taxCodeId") });
  // Not when the totals already match the scan (the last code would break them, #21 vs #24 loop),
  // nor next to #24's own code fix, which is worked out from this invoice's printed tax.
  const totalsMatchScan = !totalMismatch && (originalExtractedTotal ?? 0) > 0;
  if (lastTax && !totalsMatchScan && !rateCode) {
    const currentCode = lastTax.current ? taxCodeById.get(lastTax.current) : undefined;
    // eslint-disable-next-line react-hooks/refs -- handleTaxCodeSelect touches a ref only when clicked, never during render
    reviewIssues.push({
      text: `${linkedVendorName}'s last invoice${lastTax.number ? ` #${lastTax.number}` : ""} used ${lastTax.label}; this one has ${currentCode ? getTaxCodeLabel(currentCode) : lastTax.current ? "another tax code" : "no tax code"}.`,
      onGo: () => goToField("taxCodeId"),
      action: { label: `Use ${lastTax.label}`, onClick: () => handleTaxCodeSelect(lastTax.taxCodeId) },
    });
  }
  if (!cleanValue(invoice.amountBeforeTax)) reviewIssues.push({ text: "Amount before tax is missing.", onGo: () => goToField("amountBeforeTax") });
  if (!cleanValue(invoice.totalAfterTax)) reviewIssues.push({ text: "Total amount is missing.", onGo: () => goToField("totalAfterTax") });
  if (totalMismatch && originalExtractedTotal !== null) {
    // eslint-disable-next-line react-hooks/refs -- the fixes touch a ref only when clicked, never during render
    reviewIssues.push({
      text: `Financial summary doesn't match the invoice: calculated total is ${formatDetailAmount(computedTotal, currencyForAmount)} but the scanned invoice says ${formatDetailAmount(originalExtractedTotal, currencyForAmount)}.${mismatch ? ` Likely cause: ${mismatch.text}` : ""}`,
      ...mismatchFix,
    });
  }

  // `fieldErrors.vendor` only fires when the vendor NAME text is blank —
  // doesn't cover the far more common case of a vendor name that extracted
  // fine but was never matched/created against an actual QuickBooks vendor
  // record (the "+ Resolve Vendor" prompt above, gated the same way by
  // vendorResolutionRequired/vendorIsResolved). Check that first since it's
  // the one the dropdown in this section actually reflects.

  const glOptions = glAccounts.map((a) => ({ id: a.qbAccountId, label: a.name }));
  const taxOptions = taxCodes.map((code) => ({ id: getTaxCodeId(code), label: getTaxCodeLabel(code) }));

  return (
    <div className="w-full">
      {/* Header — kept short (py-xs/py-sm, not the roomier p-md/p-lg the rest
          of the screen uses) so it reads as a slim action bar rather than
          eating vertical space above the fold. */}
      <div
        className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-[var(--space-sm)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-xs)] sm:px-[var(--space-lg)] sm:py-[var(--space-sm)]"
      >
        <div className="flex items-center gap-[var(--space-sm)]">
          <button
            type="button"
            onClick={() => (returnTo ? router.push(returnTo) : router.back())}
            className="inline-flex items-center gap-[var(--space-xs)] rounded-md px-[var(--space-xs)] py-[var(--space-xs)] text-body-sm font-bold text-content-secondary hover:bg-surface-alt hover:text-content-primary"
          >
            <ChevronLeft size={18} strokeWidth={2.25} />
            Back
          </button>
          <span className="hidden text-border-strong sm:inline">|</span>
          <h1 className="hidden text-caption font-bold uppercase tracking-wide text-content-secondary sm:inline">
            {isPendingReview ? "Invoice Review" : "Edit Invoice"}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-[var(--space-xs)]">
          {isPendingReview && (
            <div ref={quickActionsRef} className="relative">
              <button
                type="button"
                onClick={() => setQuickActionsOpen((v) => !v)}
                className="inline-flex h-9 items-center gap-[var(--space-xs)] rounded-md border border-border bg-surface px-[var(--space-sm)] text-caption font-bold text-content-primary hover:bg-surface-alt"
              >
                <Zap size={14} strokeWidth={2.25} className="text-accent" />
                Quick Actions
                <ChevronDown size={14} strokeWidth={2.25} />
              </button>
              {quickActionsOpen && (
                <div className="absolute right-0 z-20 mt-[var(--space-xs)] w-56 rounded-md border border-border bg-surface py-[var(--space-xs)] shadow-lg">
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    disabled={refreshing}
                    className="flex w-full items-center gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)] text-left text-body-sm text-content-primary hover:bg-surface-alt disabled:opacity-50"
                  >
                    <RefreshCw size={14} strokeWidth={2} className={refreshing ? "animate-spin" : ""} />
                    {refreshing ? "Refreshing…" : "Refresh invoice data"}
                  </button>
                  {vendorResolutionRequired && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickActionsOpen(false);
                        setVendorDialogOpen(true);
                      }}
                      className="flex w-full items-center gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)] text-left text-body-sm text-content-primary hover:bg-surface-alt"
                    >
                      <Building2 size={14} strokeWidth={2} />
                      Resolve vendor
                    </button>
                  )}
                  {driveFileUrl && (
                    <a
                      href={driveFileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setQuickActionsOpen(false)}
                      className="flex w-full items-center gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)] text-left text-body-sm text-content-primary hover:bg-surface-alt"
                    >
                      <BrandIcon name="google-drive" size={14} />
                      Open in Google Drive
                    </a>
                  )}
                  {oneDriveFileUrl && (
                    <a
                      href={oneDriveFileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setQuickActionsOpen(false)}
                      className="flex w-full items-center gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-sm)] text-left text-body-sm text-content-primary hover:bg-surface-alt"
                    >
                      <BrandIcon name="onedrive" size={14} />
                      Open in OneDrive
                    </a>
                  )}
                </div>
              )}
            </div>
          )}

          {isPendingReview && onExpenseClaim ? (
            // Posted or rejected only with its claim — saving is the one action here.
            <button
              type="button"
              onClick={() => void handleQuickSave()}
              disabled={isSaveDisabled}
              className="inline-flex h-9 items-center gap-[var(--space-xs)] rounded-md bg-accent px-[var(--space-md)] text-caption font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-45"
            >
              <Save size={14} strokeWidth={2.25} />
              {updatingExtractedData ? "Saving…" : "Save & back to claims"}
            </button>
          ) : isPendingReview && (
            <button
              type="button"
              onClick={() => void handleQuickSave()}
              disabled={isSaveDisabled}
              className="inline-flex h-9 items-center gap-[var(--space-xs)] rounded-md border border-border bg-surface px-[var(--space-sm)] text-caption font-bold text-content-primary hover:bg-surface-alt disabled:opacity-45"
            >
              <Save size={14} strokeWidth={2.25} />
              {updatingExtractedData ? "Saving…" : "Save"}
            </button>
          )}

          {isPendingReview && onExpenseClaim ? null : isPendingReview ? (
            <>
              <button
                type="button"
                onClick={() => void handleReject()}
                disabled={isRejectDisabled}
                className="h-9 rounded-md border border-status-danger-border bg-status-danger-bg px-[var(--space-sm)] text-caption font-bold text-status-danger-text disabled:opacity-45"
              >
                {rejecting ? "Rejecting…" : "Reject"}
              </button>
              <button
                type="button"
                onClick={() => void handlePrimaryAction()}
                disabled={isPostDisabled}
                className="h-9 rounded-md bg-accent px-[var(--space-md)] text-caption font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-45"
              >
                {posting ? "Posting…" : TIER_COPY[tier].action.replace("{provider}", provider.name)}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleSaveChanges()}
              disabled={isSaveDisabled}
              className="h-9 rounded-md bg-accent px-[var(--space-md)] text-caption font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-45"
            >
              {updatingExtractedData ? "Saving…" : "Save Changes"}
            </button>
          )}
        </div>
      </div>

      {/* Top block: the scanned copy on the left (sticky under the review
          header while the block is in view), the review fields on the right.
          Line items, extra charges and discounts run full width below it. */}
      <div className="flex flex-col gap-[var(--space-md)] p-[var(--space-md)] sm:gap-[var(--space-lg)] sm:p-[var(--space-lg)]">
        <div
          style={{ "--v2-aside-w": `${asideWidth}px` } as CSSProperties}
          className="flex flex-col gap-[var(--space-md)] sm:gap-[var(--space-lg)] lg:grid lg:grid-cols-[var(--v2-aside-w)_auto_minmax(0,1fr)]"
        >
          {/* 53px = the review header (36px buttons + 2×8px padding + 1px border); 64px = the app header (AppShell h-16). */}
          <div className="flex min-w-0 flex-col lg:sticky lg:top-[calc(53px_+_var(--space-lg))] lg:h-[calc(100dvh_-_117px_-_2*var(--space-lg))] lg:self-start">
            <div className="flex flex-col overflow-hidden rounded-lg lg:min-h-0 lg:flex-1 border border-border bg-surface shadow-sm">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-[var(--space-md)] gap-y-[var(--space-xs)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-sm)]">
                <span className="text-caption font-bold uppercase tracking-wide text-content-secondary">Scanned Copy</span>
                <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
                  {!isPdf && previewUrl && (
                    <div className="flex items-center gap-[var(--space-xs)]">
                      <button
                        type="button"
                        onClick={() => setScanZoom((z) => Math.max(SCAN_MIN_ZOOM, z - SCAN_ZOOM_STEP))}
                        disabled={scanZoom <= SCAN_MIN_ZOOM}
                        aria-label="Zoom out"
                        className="text-content-secondary disabled:opacity-40"
                      >
                        <ZoomOut size={16} strokeWidth={2} />
                      </button>
                      <span className="w-9 text-center text-caption font-semibold text-content-secondary">
                        {Math.round(scanZoom * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => setScanZoom((z) => Math.min(SCAN_MAX_ZOOM, z + SCAN_ZOOM_STEP))}
                        disabled={scanZoom >= SCAN_MAX_ZOOM}
                        aria-label="Zoom in"
                        className="text-content-secondary disabled:opacity-40"
                      >
                        <ZoomIn size={16} strokeWidth={2} />
                      </button>
                    </div>
                  )}
                  {previewUrl && (
                    <a href={previewUrl} download target="_blank" rel="noopener noreferrer" aria-label="Download scanned copy" className="text-content-secondary hover:text-accent">
                      <Download size={16} strokeWidth={2} />
                    </a>
                  )}
                  {previewUrl && (
                    <button type="button" onClick={handlePrint} aria-label="Print scanned copy" className="text-content-secondary hover:text-accent">
                      <Printer size={16} strokeWidth={2} />
                    </button>
                  )}
                  {driveFileUrl && (
                    <a href={driveFileUrl} target="_blank" rel="noopener noreferrer" aria-label="View in Google Drive">
                      <BrandIcon name="google-drive" size={16} />
                    </a>
                  )}
                  {oneDriveFileUrl && (
                    <a href={oneDriveFileUrl} target="_blank" rel="noopener noreferrer" aria-label="View in OneDrive">
                      <BrandIcon name="onedrive" size={16} />
                    </a>
                  )}
                  {previewHref && (
                    <Link href={previewHref} className="text-caption font-bold text-accent">
                      Open
                    </Link>
                  )}
                </div>
              </div>

              {/* Fixed height when stacked; fills the sticky column from lg. */}
              <div
                className={`relative h-[600px] min-h-0 bg-page lg:h-auto lg:flex-1 ${scanZoom > 1 ? "overflow-auto" : "overflow-hidden"}`}
              >
                {scanLoading && previewUrl && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Spinner size="md" />
                  </div>
                )}
                {previewUrl ? (
                  isPdf ? (
                    <iframe src={previewUrl} title="Invoice scan" className="h-full w-full border-none" onLoad={() => setScanLoading(false)} />
                  ) : scanZoom > 1 ? (
                    // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote S3 URL, not a static local asset next/image can optimize.
                    <img
                      src={previewUrl}
                      alt="Invoice scan"
                      style={{ width: `${scanZoom * 100}%`, maxWidth: "none" }}
                      onLoad={() => setScanLoading(false)}
                      onError={() => setScanLoading(false)}
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote S3 URL, not a static local asset next/image can optimize.
                    <img
                      src={previewUrl}
                      alt="Invoice scan"
                      className="h-full w-full object-contain"
                      onLoad={() => setScanLoading(false)}
                      onError={() => setScanLoading(false)}
                    />
                  )
                ) : (
                  <div className="flex h-full items-center justify-center px-[var(--space-md)] text-center">
                    <p className="text-body-sm text-content-secondary">No scanned copy available for this invoice.</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Column-width drag handle — only the grip pill is draggable (the
              thin track around it is just a visual divider). */}
          <div className="hidden shrink-0 items-start justify-center self-stretch rounded-md bg-surface-alt lg:flex lg:w-2">
            {/* Sticky so the grip stays at mid-screen however tall the page is. */}
            <div
              onPointerDown={handleAsideResizeStart}
              onPointerMove={handleAsideResizeMove}
              onPointerUp={handleAsideResizeEnd}
              onPointerCancel={handleAsideResizeEnd}
              onDoubleClick={() => setAsideWidth(ASIDE_DEFAULT_WIDTH)}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panel"
              title="Drag to resize · double-click to reset"
              className="sticky top-[45vh] z-10 flex h-10 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-full border border-border-strong bg-surface text-content-secondary shadow-sm hover:border-accent hover:text-accent active:cursor-grabbing"
            >
              <GripVertical size={14} strokeWidth={2.25} />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-[var(--space-md)]">
            {onExpenseClaim && (
              <div className="rounded-md border border-status-info-border bg-status-info-bg px-[var(--space-md)] py-[var(--space-sm)] text-body-sm text-status-info-text">
                <span className="font-semibold">Reimbursement receipt.</span> Fix anything the scan got wrong — vendor, date, amounts, GL account —
                then press Save. It&apos;s posted with its claim, as one bill payable to the employee, when the claim is approved, never on its own.{" "}
                <Link href={returnTo ?? "/reimbursements"} className="font-bold underline">
                  Back to reimbursements
                </Link>
              </div>
            )}
            {/* Hero */}
            <InvoiceHeroCard
              themeClasses={TIER_CLASSES[tier]}
              badgeVariant={tier === "success" ? "success" : tier === "warning" ? "warning" : "error"}
              badgeLabel={TIER_COPY[tier].status}
              confidenceScore={frozenConfidenceScore ?? 0}
              realmId={realmId}
              vendorName={invoice.vendor || "Select Vendor"}
              invoiceNumber={cleanValue(invoice.invoiceNumber) || null}
              invoiceDate={cleanValue(invoice.invoiceDate) ? toDateInputValue(invoice.invoiceDate) || invoice.invoiceDate : null}
              dueDate={cleanValue(invoice.dueDate) ? toDateInputValue(invoice.dueDate) || invoice.dueDate : null}
              totalAmountDisplay={totalAmountDisplay}
              reason={
                isPendingReview && reasonDisplay
                  ? {
                      title: "Why this requires review",
                      message: reasonDisplay.message,
                      issues: reviewIssues,
                    }
                  : null
              }
            />

            {/* Invoice Information */}
            <SectionCard
              title="Invoice Information"
              badge={
                invoiceInfoTopError && (
                  <Badge variant="error" className="max-w-[260px] truncate">
                    {invoiceInfoTopError}
                  </Badge>
                )
              }
            >
              <FieldRow id="field-vendor" label="Vendor Name" required>
                {isPendingReview ? (
                  // Falls back to the backend's own auto-match when the user
                  // never went through the manual "Change vendor" flow — mirrors
                  // the fallback chain submitToQuickBooks uses when posting.
                  //
                  // linkedVendorId can be a dangling reference (the vendor
                  // record it points to was deleted and recreated under a new
                  // _id, e.g. after a disconnect/resync) — a raw <select>
                  // whose value matches no <option> falls back to displaying
                  // the FIRST option, which misleadingly looked "selected" when
                  // a same-named vendor happened to be first in the list. Only
                  // ever pass a value that's actually in `vendors`; otherwise
                  // show the real "nothing selected" placeholder.
                  (() => {
                    const vendorIsStale = Boolean(linkedVendorId) && !linkedVendorExists && !vendorsLoading;
                    return (
                      <>
                        <div className="flex justify-end">
                          <CreatableCombobox
                            floating
                            options={vendors.map((v) => ({ id: v._id, label: v.displayName }))}
                            noun="vendor"
                            ariaLabel="Vendor Name"
                            value={linkedVendorExists ? linkedVendorId : ""}
                            error={fieldErrors.vendor}
                            onSelect={handleVendorSelect}
                            onAddNew={(name) => {
                              // Never prefill a name a vendor already has (it would make a duplicate).
                              setAddVendorName(name || (exactNameVendor ? "" : invoice.vendor || ""));
                              setAddVendorOpen(true);
                            }}
                            suggestedNew={!linkedVendorExists && !exactNameVendor ? invoice.vendor?.trim() : undefined}
                            picks={suggestedMatches.map((v) => ({
                              id: v._id,
                              reason: v._id === exactNameVendor?._id ? "Same name as on the invoice" : `Similar to the scanned name “${invoice.vendor?.trim()}”`,
                            }))}
                            className="max-w-[18rem]"
                          />
                          {!linkedVendorExists && !exactNameVendor && invoice.vendor?.trim() && (
                            <button
                              type="button"
                              onClick={() => {
                                setAddVendorName(invoice.vendor.trim());
                                setAddVendorOpen(true);
                              }}
                              className="mt-[var(--space-xs)] block text-right text-caption font-semibold text-accent hover:underline"
                            >
                              + Create “{invoice.vendor.trim()}”
                            </button>
                          )}
                        </div>
                        {bestMatch && (
                          <div className="mt-[var(--space-xs)] flex justify-end">
                            <span className="relative inline-flex max-w-[18rem]">
                              <button
                                type="button"
                                onClick={() => handleVendorSelect(bestMatch._id)}
                                className="inline-flex min-h-[44px] min-w-0 items-center truncate rounded-md border border-dashed border-accent bg-surface px-[var(--space-sm)] text-caption font-semibold text-accent-text-on-bg hover:bg-surface-alt"
                              >
                                <span className="truncate">Use {bestMatch.displayName}</span>
                              </button>
                              {/* The same name isn't a guess, so no AI sign on it. */}
                              {bestMatch._id !== exactNameVendor?._id && <AiSign reason={`Similar to the scanned name “${invoice.vendor?.trim()}”`} />}
                            </span>
                          </div>
                        )}
                        {vendorIsStale && (
                          <p className="mt-[var(--space-xs)] text-right text-caption font-medium text-status-warning-text">
                            Linked vendor record no longer exists (it may have been deleted and re-synced) — please
                            re-select the vendor above.
                          </p>
                        )}
                      </>
                    );
                  })()
                ) : (
                  // Not editable outside pending review — the vendor is already
                  // linked to a QB vendor record with no safe way to change it here.
                  <span className="block w-full text-right text-body-sm font-bold text-content-primary">{invoice.vendor || "—"}</span>
                )}
                {fieldErrors.vendor && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-semibold text-status-danger-text">
                    {fieldErrors.vendor}
                  </p>
                )}
              </FieldRow>
              <FieldRow id="field-invoiceNumber" label="Invoice Number" required>
                <InlineEditField
                  ariaLabel="Invoice Number"
                  value={invoice.invoiceNumber}
                  onCommit={(v) => updateField("invoiceNumber", v)}
                  placeholder="Enter Invoice Number"
                  error={fieldErrors.invoiceNumber}
                  className="text-right"
                />
              </FieldRow>
              <FieldRow label="Invoice Date">
                <div className="flex justify-end">
                  <input
                    type="date"
                    value={toDateInputValue(invoice.invoiceDate)}
                    onChange={(e) => updateField("invoiceDate", e.target.value)}
                    className="rounded-md border border-border bg-surface px-[var(--space-sm)] py-[var(--space-xs)] text-right text-body-sm font-medium text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40"
                  />
                </div>
                {!toDateInputValue(invoice.invoiceDate) && cleanValue(invoice.invoiceDate) && (
                  <p className="mt-1 text-right text-caption text-content-muted">
                    Extracted: {invoice.invoiceDate} — pick a date above to fix the format
                  </p>
                )}
              </FieldRow>
              <FieldRow label="Due Date">
                <div className="flex justify-end">
                  <input
                    type="date"
                    value={toDateInputValue(invoice.dueDate)}
                    onChange={(e) => updateField("dueDate", e.target.value)}
                    className="rounded-md border border-border bg-surface px-[var(--space-sm)] py-[var(--space-xs)] text-right text-body-sm font-medium text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40"
                  />
                </div>
                {!toDateInputValue(invoice.dueDate) && cleanValue(invoice.dueDate) && (
                  <p className="mt-1 text-right text-caption text-content-muted">
                    Extracted: {invoice.dueDate} — pick a date above to fix the format
                  </p>
                )}
              </FieldRow>
              <FieldRow id="field-currency" label="Currency" required>
                <div className="flex justify-end">
                  <SelectDropdown
                    uiSize="sm"
                    error={fieldErrors.currency}
                    value={invoice.currency}
                    onChange={(e) => updateField("currency", e.target.value)}
                    className="w-32"
                  >
                    <option value="" disabled>
                      Select Currency
                    </option>
                    {CURRENCY_OPTIONS.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </SelectDropdown>
                </div>
                {fieldErrors.currency && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-semibold text-status-danger-text">
                    {fieldErrors.currency}
                  </p>
                )}
              </FieldRow>
              <FieldRow id="field-glAccountId" label={linkedVendorExists ? "GL Code / Category (vendor default)" : "GL Code / Category"} required>
                <div className="relative flex justify-end">
                  <CreatableCombobox
                    floating
                    tone={aiFilled?.gl ? "suggested" : "default"}
                    // A fixed asset posts to a fixed-asset account only.
                    options={glAccounts.filter((a) => !fixedAssetOn || faTags.faCostIds.has(a.qbAccountId)).map((a) => ({ id: a.qbAccountId, label: a.name }))}
                    noun="GL account"
                    ariaLabel="GL Code / Category"
                    // Mixed: no single account applies, so nothing is selected
                    // in the list and the box just says so.
                    value={glAccountsMixedAcrossLines ? "" : invoice.glAccountId}
                    valueLabel={glAccountsMixedAcrossLines ? "Multiple GLs selected" : undefined}
                    error={glAccountsMixedAcrossLines ? undefined : fieldErrors.glAccountId}
                    placeholder={
                      glAccountsLoading
                        ? "Loading accounts…"
                        : resolvedGlAccountName ||
                          (!glAccountsError && glAccounts.length === 0 ? "No GL accounts configured" : "Select GL Account")
                    }
                    onSelect={applyGlPick}
                    picks={suggestions.picks.map((p) => ({ id: p.pick.glAccountId, reason: p.reason, badge: <ConfidenceLabel level={p.pick.confidence} ai={p.pick.step === "ai"} /> }))}
                    onAddNew={(name) => {
                      setAddGlName(name);
                      setAddGlOpen(true);
                    }}
                    className="max-w-[18rem]"
                  />
                  {aiFilled?.gl && <AiSign reason={aiFilled.gl.reason} />}
                </div>
                {fieldErrors.glAccountId && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-semibold text-status-danger-text">
                    {fieldErrors.glAccountId}
                  </p>
                )}
                {glAccountsMixedAcrossLines && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-medium text-status-warning-text">
                    Multiple GL codes selected across line items, extra charges and discounts — picking one here replaces all of them.
                  </p>
                )}
                {glAccountsErrorDisplay && (
                  <div className="mt-[var(--space-xs)] text-right">
                    <p className="text-caption font-semibold text-status-danger-text">
                      Couldn&apos;t load GL accounts — {glAccountsErrorDisplay.message}
                    </p>
                  </div>
                )}
              </FieldRow>
              <FieldRow id="field-taxCodeId" label={linkedVendorExists ? "Tax Code (vendor default)" : "Tax Code"}>
                <div className="relative flex justify-end">
                  <CreatableCombobox
                    floating
                    tone={aiFilled?.tax ? "suggested" : "default"}
                    options={taxOptions}
                    noun="tax code"
                    ariaLabel="Tax Code"
                    value={invoice.taxCodeId}
                    clearLabel="No tax code"
                    placeholder={
                      taxCodesLoading
                        ? "Loading tax codes…"
                        : resolvedTaxCodeName ||
                          (!taxCodesError && taxCodes.length === 0 ? "No tax codes configured" : "Select Tax Code (optional)")
                    }
                    onSelect={handleTaxCodeSelect}
                    picks={lastTax ? [{ id: lastTax.taxCodeId, reason: `Used on ${linkedVendorName}'s last invoice${lastTax.number ? ` #${lastTax.number}` : ""}` }] : undefined}
                    className="max-w-[18rem]"
                  />
                  {aiFilled?.tax && <AiSign reason={aiFilled.tax.reason} />}
                </div>
                {taxCodesMixedAcrossLines && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-medium text-status-warning-text">
                    Multiple tax codes selected across line items — picking one here replaces all of them.
                  </p>
                )}
                {taxCodesErrorDisplay && (
                  <div className="mt-[var(--space-xs)] text-right">
                    <p className="text-caption font-semibold text-status-danger-text">
                      Couldn&apos;t load tax codes — {taxCodesErrorDisplay.message}
                    </p>
                  </div>
                )}
              </FieldRow>
              {/* <FieldRow label="Uploaded By">
                <span className="block w-full text-right text-body-sm font-bold text-content-primary">
                  {getUserDisplayName(invoiceObject?.uploadedBy) || "—"}
                </span>
              </FieldRow> */}
              <div className="border-t border-border px-[var(--space-md)] py-[var(--space-sm)] text-caption text-content-muted">
                {lastModifiedByName && <>Last modified by {lastModifiedByName}</>}
                {lastModifiedByName && realmId && " · "}
                {realmId && <>Linked to {provider.name} ({provider.companyIdLabel}): {realmId}</>}
                {!lastModifiedByName && !realmId && "—"}
              </div>
            </SectionCard>

            {/* Prepayment and fixed asset: shown only when detected, switched on or asked for. */}
            {!isClaimReceipt && !prepaymentRelevant && !(faTags.ready && faRelevant) && (
              <button
                type="button"
                onClick={() => setShowTreatments(true)}
                className="self-start text-caption font-semibold text-accent hover:underline"
              >
                Prepayment or fixed asset? Set it up
              </button>
            )}

            {/* Prepayment — service period and the prepaid-account switch */}
            {!isClaimReceipt && prepaymentRelevant && (
              <div id="field-servicePeriod">
                <SectionCard
                  title="Service Period & Prepayment"
                  defaultOpen
                  forceOpen={!!fieldErrors.servicePeriod || prepaymentOn === true}
                  badge={prepaymentOn === true ? <Badge variant="warning">Prepayment</Badge> : undefined}
                >
                  <PrepaymentFields
                    start={prepayment.start}
                    end={prepayment.end}
                    on={prepaymentOn}
                    detected={!!invoiceObject?.prepaymentDetected}
                    expenseAccountName={resolvedGlAccountName}
                    onChange={editPrepayment}
                  />
                </SectionCard>
              </div>
            )}

            {/* Fixed asset — the GL's fixed-asset tag (or the scan's suggestion) drives the banner and the switch */}
            {!isClaimReceipt && faTags.ready && faRelevant && (
              <SectionCard
                title="Fixed Asset"
                defaultOpen
                forceOpen={fixedAssetOn}
                badge={fixedAssetOn ? <Badge variant="warning">Fixed asset</Badge> : undefined}
              >
                <FixedAssetFields
                  on={fixedAssetOn}
                  glFaCost={glFaCost}
                  detected={!!invoiceObject?.fixedAssetDetected}
                  suggested={!!invoiceObject?.fixedAssetSuggested}
                  hasFaAccount={faTags.faCostIds.size > 0}
                  detection={faTags.detection}
                  glAccountName={resolvedGlAccountName}
                  glIsGuess={!!aiFilled?.gl}
                  onChange={editFixedAsset}
                />
              </SectionCard>
            )}

            {/* Financial Summary */}
            <SectionCard
              title="Financial Summary"
              badge={
                !isBalanced ? (
                  <Badge variant="warning">Mismatch</Badge>
                ) : originalExtractedTotal !== null && originalExtractedTotal > 0 ? (
                  // Only when there was a scanned total to actually compare against.
                  <Badge variant="success">Match</Badge>
                ) : null
              }
              forceOpen={Boolean(fieldErrors.amountBeforeTax || fieldErrors.taxAmount || fieldErrors.totalAfterTax)}
            >
              <FieldRow id="field-amountBeforeTax" label="Before Tax" required={!hasLineItemsForTotal}>
                {hasLineItemsForTotal ? (
                  // Not independently editable once line items exist — always
                  // their sum. Add/edit/remove a line item to change this.
                  <ReadOnlyAmount>{formatDetailAmount(invoice.amountBeforeTax || null, currencyForAmount)}</ReadOnlyAmount>
                ) : (
                  <InlineEditField
                    ariaLabel="Amount Before Tax"
                    value={invoice.amountBeforeTax}
                    onCommit={(v) => updateField("amountBeforeTax", v)}
                    placeholder="Enter Amount Before Tax"
                    inputMode="decimal"
                    error={fieldErrors.amountBeforeTax}
                    formatDisplay={(v) => formatDetailAmount(v || null, currencyForAmount)}
                    className="text-right"
                  />
                )}
              </FieldRow>
              {/* Read-only here — these amounts are edited in their own
                  dedicated sections below (Extra Charges / Discounts). Shown
                  only when non-zero, so an invoice with neither doesn't carry
                  two empty rows for no reason. */}
              {extraChargesSum > 0 && (
                <FieldRow label="Extra Charges">
                  <ReadOnlyAmount>+ {formatDetailAmount(extraChargesSum, currencyForAmount)}</ReadOnlyAmount>
                </FieldRow>
              )}
              {discountsSum > 0 && (
                <FieldRow label="Discounts">
                  <ReadOnlyAmount className="text-status-success-text">− {formatDetailAmount(discountsSum, currencyForAmount)}</ReadOnlyAmount>
                </FieldRow>
              )}
              {/* Not independently editable — each line item × its tax code's
                  QuickBooks rate (vendor default unless the line overrides it),
                  less discounts that carry a tax code. Extra charges are never taxed. With more than one
                  rate charged, each gets its own row, then the total. */}
              {taxBreakdown.length > 1 &&
                taxBreakdown.map((entry) => (
                  <FieldRow key={entry.rateId} label={taxRateRowLabel(entry)}>
                    <ReadOnlyAmount>{formatDetailAmount(entry.amount, currencyForAmount)}</ReadOnlyAmount>
                  </FieldRow>
                ))}
              <FieldRow id="field-taxAmount" label={taxTotalRowLabel}>
                <ReadOnlyAmount>{formatDetailAmount(computedTax, currencyForAmount)}</ReadOnlyAmount>
                {taxAddedAsLine ? (
                  <p className="mt-[var(--space-xs)] text-right text-caption text-content-secondary">
                    Tax as scanned — no tax code on any line, so it goes on the claim&apos;s bill as its own line.
                  </p>
                ) : hasLineItemsForTotal && lineItemsTax.usedCodeIds.length === 0 && (
                  <p className="mt-[var(--space-xs)] text-right text-caption text-content-secondary">
                    No tax code on any line item.
                  </p>
                )}
                {lineItemsTax.hasUnknownRate && (
                  <p className="mt-[var(--space-xs)] text-right text-caption font-medium text-status-warning-text">
                    A tax code on these line items has no rate from {provider.name} yet — sync tax codes, or its tax is counted
                    as 0.
                  </p>
                )}
              </FieldRow>
              <FieldRow id="field-totalAfterTax" label="Total" highlight>
                {/* Not independently editable — always line items (or 0) plus
                    tax plus extra charges minus discounts. The only way to
                    change it is to change one of those. */}
                <ReadOnlyAmount className="font-black text-content-primary">
                  {formatDetailAmount(invoice.totalAfterTax || null, currencyForAmount)}
                </ReadOnlyAmount>
                <p className="mt-[var(--space-xs)] text-right text-tiny text-content-muted">
                  {hasLineItemsForTotal
                    ? "Computed from line items + tax + extra charges − discounts"
                    : "No line items yet — add at least one to compute a total"}
                </p>
              </FieldRow>
              {totalMismatch && (
                <div className="mx-[var(--space-md)] mb-[var(--space-md)] mt-[var(--space-sm)] flex items-start gap-[var(--space-xs)] rounded-md border border-status-warning-border bg-status-warning-bg p-[var(--space-sm)]">
                  <AlertTriangle size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-status-warning-text" />
                  <p className="text-caption font-medium text-status-warning-text">
                    Posting <strong className="text-content-primary">{formatDetailAmount(computedTotal, currencyForAmount)}</strong>, but the scan showed{" "}
                    <strong className="text-content-primary">{formatDetailAmount(originalExtractedTotal, currencyForAmount)}</strong>. Please double-check before posting.
                    {mismatch && <span className="mt-1 block">Likely cause: {mismatch.text}</span>}
                    {/* eslint-disable-next-line react-hooks/refs -- the fix touches a ref only when clicked */}
                    {mismatchFix.action && (
                      <button
                        type="button"
                        onClick={mismatchFix.action.onClick}
                        className="mt-[var(--space-xs)] block rounded-md bg-accent px-[var(--space-sm)] py-0.5 text-caption font-bold text-accent-ink hover:bg-accent-hover"
                      >
                        {mismatchFix.action.label}
                      </button>
                    )}
                  </p>
                </div>
              )}
            </SectionCard>

            {/* Item Description Notes */}
            <SectionCard
              title="Item Description Notes"
              badge={<StickyNote size={14} strokeWidth={2} className="text-content-muted" />}
              defaultOpen={false}
            >
              <div className="px-[var(--space-md)] py-[var(--space-md)]">
                <InlineEditField
                  ariaLabel="Item Description Notes"
                  value={invoice.itemDescriptionsText}
                  onCommit={(v) => updateField("itemDescriptionsText", v)}
                  multiline
                  align="left"
                  placeholder="Enter item description notes"
                />
              </div>
            </SectionCard>

            {/* Status History */}
            {statusHistory.length > 0 && (
              <SectionCard title="Status History" defaultOpen={false}>
                <div className="flex flex-col gap-[var(--space-md)] px-[var(--space-md)] py-[var(--space-md)]">
                  {statusHistory.map((entry, index) => {
                    const isLast = index === statusHistory.length - 1;
                    const entryReason = translateInvoiceReason(entry.reason);
                    const changedByName = getUserDisplayName(entry.changedBy);
                    return (
                      <div key={index} className="flex gap-[var(--space-sm)]">
                        <span
                          className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                            isLast ? "border-accent bg-accent" : "border-border-strong bg-border"
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-content-primary">
                            {entry.postedStatus ? entry.postedStatus.charAt(0).toUpperCase() + entry.postedStatus.slice(1) : "—"}
                          </p>
                          {(changedByName || entry.changedAt) && (
                            <p className="text-caption text-content-secondary">
                              {changedByName && `By ${changedByName}`}
                              {changedByName && entry.changedAt && "  ·  "}
                              {entry.changedAt && formatDetailDateTime(entry.changedAt)}
                            </p>
                          )}
                          {entryReason && <p className="text-caption font-semibold text-accent">{entryReason.message}</p>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </SectionCard>
            )}

            {/* Vendor Details */}
            <SectionCard
              title="Vendor Details"
              defaultOpen={false}
            >
              <FieldRow label="Vendor Address" stacked>
                <InlineEditField
                  ariaLabel="Vendor Address"
                  value={invoice.vendorAddress}
                  onCommit={(v) => updateField("vendorAddress", v)}
                  multiline
                  align="left"
                  placeholder="Enter Vendor Address"
                />
              </FieldRow>
              <FieldRow label="Bank & Wire Details" stacked>
                <InlineEditField
                  ariaLabel="Vendor Bank Details"
                  value={invoice.vendorBankDetails}
                  onCommit={(v) => updateField("vendorBankDetails", v)}
                  multiline
                  align="left"
                  placeholder="Enter Vendor Bank Details"
                />
              </FieldRow>
            </SectionCard>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-[var(--space-md)]">
          <div className="flex flex-wrap items-center gap-[var(--space-md)]">
            <label className="flex items-center gap-[var(--space-xs)] text-caption font-semibold text-content-primary">
              <input
                type="checkbox"
                checked={showCharges}
                onChange={(e) => void toggleSection(e.target.checked, extraCharges.length, "extra charge", setShowCharges, () => editExtraCharges([]))}
              />
              Extra charges
            </label>
            <label className="flex items-center gap-[var(--space-xs)] text-caption font-semibold text-content-primary">
              <input
                type="checkbox"
                checked={showDiscounts}
                onChange={(e) => void toggleSection(e.target.checked, discounts.length, "discount", setShowDiscounts, () => editDiscounts([]))}
              />
              Discount
            </label>
          </div>

          {/* Line Items */}
          <div id="field-lineItems" className="scroll-mt-24">
            <SectionCard
              title={`Line Items (${lineItems.length})`}
              hint="Click a value or its pencil to inline edit."
            >
              <div className="flex flex-col px-[var(--space-md)] py-[var(--space-md)]">
                <LineHeaderRow labels={["Item", "GL account", "Tax", "Qty", "Unit price", "Amount"]} />
                {lineItems.map((item, index) => (
                  <div key={index} className={`${LINE_ROW_CLASS} border-b border-border py-[var(--space-sm)]`}>
                    <div className={ITEM_CELL_CLASS}>
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-bg text-caption font-bold text-accent-text-on-bg">
                        {index + 1}
                      </span>
                      <InlineEditField
                        ariaLabel={`Line item ${index + 1} description`}
                        value={item.description}
                        onCommit={(v) => updateLineItem(index, "description", v)}
                        onEnter={() => unitPriceFieldRefs.current[index]?.startEdit()}
                        placeholder="Item description"
                        align="left"
                        className="min-w-0 flex-1 font-semibold"
                      />
                    </div>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>GL account</span>
                      {/* A line always carries an explicit GL (filled from the vendor on load, or picked here). */}
                      <CreatableCombobox
                        floating
                        options={glOptions}
                        noun="GL account"
                        ariaLabel={`Line item ${index + 1} GL account`}
                        value={item.glAccountId || ""}
                        placeholder="Select GL"
                        title={glAccounts.find((a) => a.qbAccountId === item.glAccountId)?.name || "Select GL"}
                        onSelect={(id) => updateLineItemGlAccount(index, id)}
                      />
                    </label>
                    {/* Editable regardless of postedStatus, same as the GL box —
                        editing an already-posted invoice re-syncs its bill via
                        updateBillInQB, which reads this same per-line taxCodeId.
                        For no tax, pick a 0% code (Exempt / Zero-rated / Out of Scope). */}
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>Tax</span>
                      <CreatableCombobox
                        floating
                        options={taxOptions}
                        noun="tax code"
                        ariaLabel={`Line item ${index + 1} tax code`}
                        value={item.taxCodeId || ""}
                        placeholder={taxCodesLoading ? "Loading…" : "Select Tax"}
                        title={(() => {
                          const code = taxCodeById.get(item.taxCodeId || cleanValue(invoice.taxCodeId));
                          return code ? getTaxCodeLabel(code) : "None (0%)";
                        })()}
                        onSelect={(id) => updateLineItemTaxCode(index, id)}
                      />
                    </label>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>Qty</span>
                      <InlineEditField
                        ariaLabel={`Line item ${index + 1} quantity`}
                        value={String(item.quantity)}
                        onCommit={(v) => updateLineItem(index, "quantity", v)}
                        inputMode="decimal"
                        className="rounded-md bg-surface-alt"
                      />
                    </label>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>Unit price</span>
                      <InlineEditField
                        ref={(handle) => {
                          unitPriceFieldRefs.current[index] = handle;
                        }}
                        ariaLabel={`Line item ${index + 1} unit price`}
                        value={String(item.unitPrice)}
                        onCommit={(v) => updateLineItem(index, "unitPrice", v)}
                        inputMode="decimal"
                        formatDisplay={(v) => formatDetailAmount(v || null, currencyForAmount)}
                        className="rounded-md bg-surface-alt"
                      />
                    </label>
                    <div className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>Amount</span>
                      {/* Not independently editable — always quantity × unit price. */}
                      <span className="rounded-md bg-surface-alt px-[var(--space-xs)] py-1 text-right font-bold text-content-primary">
                        {formatDetailAmount(item.amount, currencyForAmount)}
                      </span>
                    </div>
                    <div className={ACTIONS_CELL_CLASS}>
                      <button
                        type="button"
                        onClick={() => duplicateLineItem(index)}
                        aria-label="Duplicate line item"
                        className="text-content-muted hover:text-accent"
                      >
                        <Copy size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeLineItem(index)}
                        aria-label="Remove line item"
                        className="text-content-muted hover:text-status-danger-text"
                      >
                        <Trash2 size={14} strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addLineItem}
                  className="mt-[var(--space-sm)] flex items-center justify-center gap-[var(--space-xs)] rounded-md border border-dashed border-border-strong py-[var(--space-sm)] text-body-sm font-semibold text-accent hover:bg-accent-bg/40"
                >
                  <Plus size={14} strokeWidth={2.5} />
                  Add line item
                </button>
              </div>
            </SectionCard>
          </div>

          {/* Extra Charges */}
          {showCharges && (
            <SectionCard
              title={`Extra Charges (${extraCharges.length})`}
              hint="Click a value or its pencil to inline edit."
            >
              <div className="flex flex-col px-[var(--space-md)] py-[var(--space-md)]">
                {extraCharges.length > 0 && <LineHeaderRow labels={["Charge", "GL account", "", "", "", "Amount"]} />}
                {extraCharges.map((charge, index) => (
                  <div key={index} className={`${LINE_ROW_CLASS} border-b border-border py-[var(--space-sm)]`}>
                    <div className={ITEM_CELL_CLASS}>
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-bg text-caption font-bold text-accent-text-on-bg">
                        {index + 1}
                      </span>
                      <InlineEditField
                        ariaLabel={`Extra charge ${index + 1} description`}
                        value={charge.description}
                        onCommit={(v) => updateExtraChargeDescription(index, v)}
                        onEnter={() => extraChargeAmountFieldRefs.current[index]?.startEdit()}
                        placeholder="Charge description"
                        align="left"
                        className="min-w-0 flex-1 font-semibold"
                      />
                    </div>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>GL account</span>
                      <CreatableCombobox
                        floating
                        options={glOptions}
                        noun="GL account"
                        ariaLabel={`Extra charge ${index + 1} GL account`}
                        value={charge.glAccountId || ""}
                        placeholder="Select GL"
                        title={glAccounts.find((a) => a.qbAccountId === charge.glAccountId)?.name || "Select GL"}
                        onSelect={(id) => updateExtraChargeGlAccount(index, id)}
                      />
                    </label>
                    <label className={`${FIELD_LABEL_CLASS} md:col-start-5 xl:col-start-6`}>
                      <span className={CELL_LABEL_CLASS}>Amount</span>
                      <InlineEditField
                        ref={(handle) => {
                          extraChargeAmountFieldRefs.current[index] = handle;
                        }}
                        ariaLabel={`Extra charge ${index + 1} amount`}
                        value={String(charge.amount)}
                        onCommit={(v) => updateExtraChargeAmount(index, v)}
                        inputMode="decimal"
                        formatDisplay={(v) => formatDetailAmount(v || null, currencyForAmount)}
                        className={`rounded-md bg-surface-alt font-bold ${TIER_CLASSES[tier].text}`}
                      />
                    </label>
                    <div className={ACTIONS_CELL_CLASS}>
                      <button
                        type="button"
                        onClick={() => duplicateExtraCharge(index)}
                        aria-label="Duplicate extra charge"
                        className="text-content-muted hover:text-accent"
                      >
                        <Copy size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeExtraCharge(index)}
                        aria-label="Remove extra charge"
                        className="text-content-muted hover:text-status-danger-text"
                      >
                        <Trash2 size={14} strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addExtraCharge}
                  className="mt-[var(--space-sm)] flex items-center justify-center gap-[var(--space-xs)] rounded-md border border-dashed border-border-strong py-[var(--space-sm)] text-body-sm font-semibold text-accent hover:bg-accent-bg/40"
                >
                  <Plus size={14} strokeWidth={2.5} />
                  Add extra charge
                </button>
              </div>
            </SectionCard>
          )}

          {/* Discounts */}
          {showDiscounts && (
            <SectionCard
              title={`Discounts (${discounts.length})`}
              hint="Click a value or its pencil to inline edit."
            >
              <div className="flex flex-col px-[var(--space-md)] py-[var(--space-md)]">
                {discounts.length > 0 && <LineHeaderRow labels={["Discount", "GL account", "Tax", "", "", "Amount"]} />}
                {discounts.map((discount, index) => (
                  <div key={index} className={`${LINE_ROW_CLASS} border-b border-border py-[var(--space-sm)]`}>
                    <div className={ITEM_CELL_CLASS}>
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-bg text-caption font-bold text-accent-text-on-bg">
                        {index + 1}
                      </span>
                      <InlineEditField
                        ariaLabel={`Discount ${index + 1} description`}
                        value={discount.description}
                        onCommit={(v) => updateDiscountDescription(index, v)}
                        onEnter={() => discountAmountFieldRefs.current[index]?.startEdit()}
                        placeholder="Discount description"
                        align="left"
                        className="min-w-0 flex-1 font-semibold"
                      />
                    </div>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>GL account</span>
                      <CreatableCombobox
                        floating
                        options={glOptions}
                        noun="GL account"
                        ariaLabel={`Discount ${index + 1} GL account`}
                        value={discount.glAccountId || ""}
                        placeholder="Select GL"
                        title={glAccounts.find((a) => a.qbAccountId === discount.glAccountId)?.name || "Select GL"}
                        onSelect={(id) => updateDiscountGlAccount(index, id)}
                      />
                    </label>
                    <label className={FIELD_LABEL_CLASS}>
                      <span className={CELL_LABEL_CLASS}>Tax</span>
                      {/* Optional — a discount with no code leaves tax unchanged. */}
                      <CreatableCombobox
                        floating
                        options={taxOptions}
                        noun="tax code"
                        ariaLabel={`Discount ${index + 1} tax code`}
                        value={discount.taxCodeId || ""}
                        clearLabel="No tax adjustment"
                        placeholder={taxCodesLoading ? "Loading…" : "Select Tax"}
                        title={(() => {
                          const code = taxCodeById.get(discount.taxCodeId || "");
                          return code ? getTaxCodeLabel(code) : "No tax adjustment";
                        })()}
                        onSelect={(id) => updateDiscountTaxCode(index, id)}
                      />
                    </label>
                    <label className={`${FIELD_LABEL_CLASS} md:col-start-5 xl:col-start-6`}>
                      <span className={CELL_LABEL_CLASS}>Amount</span>
                      <InlineEditField
                        ref={(handle) => {
                          discountAmountFieldRefs.current[index] = handle;
                        }}
                        ariaLabel={`Discount ${index + 1} amount`}
                        value={String(discount.amount)}
                        onCommit={(v) => updateDiscountAmount(index, v)}
                        inputMode="decimal"
                        formatDisplay={(v) => formatDetailAmount(v || null, currencyForAmount)}
                        className="rounded-md bg-surface-alt font-bold text-status-success-text"
                      />
                    </label>
                    <div className={ACTIONS_CELL_CLASS}>
                      <button
                        type="button"
                        onClick={() => duplicateDiscount(index)}
                        aria-label="Duplicate discount"
                        className="text-content-muted hover:text-accent"
                      >
                        <Copy size={14} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeDiscount(index)}
                        aria-label="Remove discount"
                        className="text-content-muted hover:text-status-danger-text"
                      >
                        <Trash2 size={14} strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addDiscount}
                  className="mt-[var(--space-sm)] flex items-center justify-center gap-[var(--space-xs)] rounded-md border border-dashed border-border-strong py-[var(--space-sm)] text-body-sm font-semibold text-accent hover:bg-accent-bg/40"
                >
                  <Plus size={14} strokeWidth={2.5} />
                  Add discount
                </button>
              </div>
            </SectionCard>
          )}
        </div>
      </div>

      <AddVendorModalV2
        open={addVendorOpen}
        onClose={() => setAddVendorOpen(false)}
        initialName={addVendorName}
        initialGlAccountId={ownGl || pickGl}
        initialTaxCodeId={ownTax || pickTax}
        suggestion={
          newVendorPick && (pickGl || pickTax)
            ? { reason: newVendorReason, glAccountId: pickGl || undefined, taxCodeId: pickTax || undefined }
            : undefined
        }
        onCreated={(vendor) => {
          updateField("vendor", vendor.displayName);
          dispatch(setSelectedVendor({ forInvoiceId: invoiceId, ...vendor }));
        }}
      />

      <AddGlAccountModalV2
        open={addGlOpen}
        onClose={() => setAddGlOpen(false)}
        initialName={addGlName}
        onCreated={applyGlAccount}
      />

      <VendorResolutionDialogV2
        invoiceId={invoiceId}
        open={vendorDialogOpen}
        onClose={() => setVendorDialogOpen(false)}
      />
    </div>
  );
}
