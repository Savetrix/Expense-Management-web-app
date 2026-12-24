"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronUp, Download, Maximize2, Minimize2, Pencil, Printer, RotateCcw, StickyNote, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import type { CSSProperties } from "react";
import { PointerEvent as ReactPointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { BrandIcon } from "@/components/icons/BrandIcon";
import { InvoiceHeroCard } from "@/components/v2/invoices/InvoiceHeroCard";
import { InvoicePrepaymentCard } from "@/components/v2/invoices/InvoicePrepaymentCard";
import { FIELD_LABEL_CLASS, ROW_FIELDS_CLASS } from "@/components/v2/invoices/InvoiceReviewContentV2";
import { Spinner } from "@/components/ui/Spinner";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { deleteInvoice, getInvoiceDetails, postInvoiceToQuickBooks } from "@/store/invoice/invoiceApi";
import { fetchQuickBooksAccounts, fetchQuickBooksTaxCodes } from "@/store/quickBooks/quickBooksApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";
import { selectActiveConnection } from "@/store/quickBooks/quickBooksSlice";
import { billReadiness } from "@/components/v2/bankTransactions/billPay";
import {
  computeLineItemsTax,
  roundMoney,
  taxCodeId as getTaxCodeId,
  taxCodeLabel as getTaxCodeLabel,
} from "@/lib/quickbooks/taxCode";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import {
  formatDetailAmount,
  formatDetailDateTime,
  getDetailInvoiceUrl,
  resolveInvoiceDetailType,
  safeDetailValue,
} from "@/lib/invoiceDetailTheme";
import { getUserDisplayName, translateInvoiceReason } from "@/lib/invoiceDisplay";
import { BankInsightsCard } from "@/components/v2/invoiceInsights/BankInsightsCard";

// Zoom only applies to the <img> case — a PDF's own embedded viewer already
// has native zoom/scroll. Same constants as InvoiceReviewContentV2/
// InvoiceDetailContent (v1) — the scanned-copy viewer behaves identically
// everywhere it appears.
const SCAN_MIN_ZOOM = 1;
const SCAN_MAX_ZOOM = 3;
const SCAN_ZOOM_STEP = 0.5;

// Same drag-to-resize range as InvoiceReviewContentV2's Scanned Copy panel —
// kept identical so the viewer behaves the same wherever it appears.
const SCAN_PANEL_DEFAULT_HEIGHT = 600;
const SCAN_PANEL_MIN_HEIGHT = 280;
const SCAN_PANEL_MAX_HEIGHT = 1000;

// Same column-width resize range as InvoiceReviewContentV2's Scanned Copy column.
const ASIDE_DEFAULT_WIDTH = 400;
const ASIDE_MIN_WIDTH = 300;
const ASIDE_MAX_WIDTH = 680;

type DetailType = "auto" | "manual" | "failed" | "pending";

// v2 counterpart of InvoiceDetailContent (v1)'s per-status THEME_CONFIG,
// remapped onto this app's real status tokens (status-success/warning/
// danger) instead of one-off hex — same mapping InvoiceReviewContentV2 uses
// for its confidence tiers, applied here to postedStatus instead.
const TYPE_CLASSES: Record<DetailType, { bg: string; border: string; text: string; badgeVariant: "success" | "warning" | "error" | "neutral"; label: string }> = {
  auto: { bg: "bg-status-success-bg", border: "border-status-success-border", text: "text-status-success-text", badgeVariant: "success", label: "Auto-Posted" },
  manual: { bg: "bg-status-warning-bg", border: "border-status-warning-border", text: "text-status-warning-text", badgeVariant: "warning", label: "Manually Posted" },
  failed: { bg: "bg-status-danger-bg", border: "border-status-danger-border", text: "text-status-danger-text", badgeVariant: "error", label: "Failed" },
  pending: { bg: "bg-surface-alt", border: "border-border", text: "text-content-secondary", badgeVariant: "neutral", label: "Pending" },
};

// Collapsible card shell — same accordion mechanics as
// InvoiceReviewContentV2's SectionCard, kept consistent across every v2
// screen that groups fields into named sections.
function SectionCard({
  title,
  badge,
  children,
  defaultOpen = true,
}: {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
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
      {open && <div className="flex flex-col">{children}</div>}
    </div>
  );
}

function DetailRow({
  label,
  value,
  isLast,
  highlight,
  highlightClassName,
}: {
  label: string;
  value: string;
  isLast?: boolean;
  highlight?: boolean;
  highlightClassName?: string;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-[var(--space-md)] px-[var(--space-md)] py-[var(--space-sm)] ${
        isLast ? "" : "border-b border-border"
      }`}
    >
      <span className="shrink-0 text-body-sm font-medium text-content-secondary">{label}</span>
      <span
        className={`min-w-0 flex-1 break-words text-right ${
          highlight ? `text-h3 font-black ${highlightClassName ?? ""}` : "text-body-sm font-bold text-content-primary"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

// Read-only twin of InvoiceReviewContentV2's labeled row field.
function ReadOnlyField({ label, value, numeric, className = "", valueClassName = "text-content-primary" }: { label: string; value: string; numeric?: boolean; className?: string; valueClassName?: string }) {
  return (
    <div className={`${FIELD_LABEL_CLASS} ${className}`}>
      <span className="text-tiny text-content-muted">{label}</span>
      <span title={value} className={`truncate rounded-md bg-surface-alt px-[var(--space-xs)] py-1 text-body-sm ${numeric ? "text-right" : ""} ${valueClassName}`}>
        {value}
      </span>
    </div>
  );
}

type ItemRow = { description?: string; glAccountId?: string | null; taxCodeId?: string | null; quantity?: number | string; unitPrice?: number | string; amount?: number | string };

// Read-only twin of InvoiceReviewContentV2's Line Items / Extra Charges /
// Discounts cards: description on line 1, the other fields in the same
// shared columns on line 2, so both screens read the same.
function ItemRowsCard({
  title,
  emptyText,
  rows,
  withTax,
  withQty,
  glName,
  taxName,
  amount,
  amountClassName,
}: {
  title: string;
  emptyText?: string;
  rows: ItemRow[];
  withTax?: boolean;
  withQty?: boolean;
  glName: (row: ItemRow) => string;
  taxName: (row: ItemRow) => string;
  amount: (value: ItemRow["amount"]) => string;
  amountClassName: string;
}) {
  return (
    <SectionCard title={`${title} (${rows.length})`} defaultOpen={rows.length > 0}>
      <div className="flex flex-col gap-[var(--space-sm)] px-[var(--space-md)] py-[var(--space-md)]">
        {rows.length === 0 && emptyText && <p className="text-body-sm text-content-secondary">{emptyText}</p>}
        {rows.map((row, index) => (
          <div key={index} className="rounded-md border border-border p-[var(--space-sm)]">
            <div className="flex items-center gap-[var(--space-sm)]">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-bg text-caption font-bold text-accent-text-on-bg">
                {index + 1}
              </span>
              <p className="min-w-0 flex-1 break-words font-semibold text-content-primary">{row.description || "—"}</p>
            </div>
            <div className={ROW_FIELDS_CLASS}>
              <ReadOnlyField label="GL account" value={glName(row)} />
              {withTax && <ReadOnlyField label="Tax" value={taxName(row)} />}
              {withQty && <ReadOnlyField label="Qty" value={safeDetailValue(row.quantity)} numeric />}
              {withQty && <ReadOnlyField label="Unit price" value={amount(row.unitPrice)} numeric />}
              <ReadOnlyField label="Amount" value={amount(row.amount)} numeric className="md:col-start-5" valueClassName={`font-bold ${amountClassName}`} />
            </div>
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

// Read-only v2 counterpart of InvoiceDetailContent (v1) — same store/thunks
// and handlers, restyled onto dense v2 tokens/SectionCard so already-posted
// (auto/manual) and failed invoices opened from the v2 invoices list stay in
// the v2 experience instead of dropping back to the v1 page.
export function InvoiceDetailContentV2({ invoiceId }: { invoiceId: string }) {
  const dispatch = useAppDispatch();
  const router = useRouter();

  // Only this page's invoice — on back/forward between invoices the store
  // still holds the previous one until the fetch lands, and showing it here
  // displayed (and on the vendor page, could leave) the wrong invoice.
  const invoiceObject = useAppSelector((state) =>
    state.invoice.selectedInvoice?._id === invoiceId ? state.invoice.selectedInvoice : null,
  );
  const fetchError = useAppSelector((state) => state.invoice.error);
  const type = resolveInvoiceDetailType(invoiceObject?.postedStatus) as DetailType;
  const theme = TYPE_CLASSES[type];
  const accessToken = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const realmId = useAppSelector((state) => state.quickBooks.realmId);
  // A cold deep link renders before AppShell picks the company; fetching then
  // sends no X-QB-Id and the API answers 400 (O5).
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const glAccounts = useAppSelector((state) => state.quickBooks.accounts);
  const taxCodes = useAppSelector((state) => state.quickBooks.taxCodes);
  const taxCodesLoading = useAppSelector((state) => state.quickBooks.taxCodesLoading);
  const taxCodesError = useAppSelector((state) => state.quickBooks.taxCodesError);
  const deleting = useAppSelector((state) => state.invoice.deleting);
  const posting = useAppSelector((state) => state.invoice.posting);
  const provider = useActiveProvider();
  // Same role rule as the bank screen: contributors never post.
  const role = useAppSelector((state) => selectActiveConnection(state)?.role?.toLowerCase());

  const [scanLoading, setScanLoading] = useState(true);
  const [scanZoom, setScanZoom] = useState(1);
  const [scanPanelHeight, setScanPanelHeight] = useState(SCAN_PANEL_DEFAULT_HEIGHT);
  const scanResizeRef = useRef<{ startY: number; startHeight: number; maxHeight: number } | null>(null);
  const scanColumnRef = useRef<HTMLDivElement>(null);
  // Height to restore on un-maximize — same as InvoiceReviewContentV2.
  const preMaximizeHeightRef = useRef(SCAN_PANEL_DEFAULT_HEIGHT);
  const isScanPanelMaximized = scanPanelHeight >= SCAN_PANEL_MAX_HEIGHT;
  const resetScanPanel = () => {
    preMaximizeHeightRef.current = SCAN_PANEL_DEFAULT_HEIGHT;
    setScanPanelHeight(SCAN_PANEL_DEFAULT_HEIGHT);
  };
  const handleToggleScanPanelMaximize = () => {
    if (isScanPanelMaximized) {
      setScanPanelHeight(preMaximizeHeightRef.current);
    } else {
      preMaximizeHeightRef.current = scanPanelHeight;
      setScanPanelHeight(SCAN_PANEL_MAX_HEIGHT);
    }
  };

  // Pointer capture (not document-level listeners) so the drag keeps
  // tracking the handle even when the cursor passes over the PDF <iframe> —
  // same approach as InvoiceReviewContentV2's Scanned Copy resize.
  const handleScanResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    // Same as InvoiceReviewContentV2: start from the rendered height and, on
    // lg where the card is pinned inside row 1, only grow into the room left.
    const viewer = event.currentTarget.previousElementSibling as HTMLElement | null;
    const card = event.currentTarget.parentElement;
    const column = scanColumnRef.current;
    const startHeight = viewer?.offsetHeight ?? scanPanelHeight;
    const room = card && column && getComputedStyle(card).position === "absolute" ? column.clientHeight - card.offsetHeight : Infinity;
    scanResizeRef.current = { startY: event.clientY, startHeight, maxHeight: startHeight + room };
  };

  const handleScanResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!scanResizeRef.current) return;
    const delta = event.clientY - scanResizeRef.current.startY;
    const next = Math.min(
      SCAN_PANEL_MAX_HEIGHT,
      scanResizeRef.current.maxHeight,
      Math.max(SCAN_PANEL_MIN_HEIGHT, scanResizeRef.current.startHeight + delta),
    );
    setScanPanelHeight(next);
  };

  const handleScanResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    scanResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // Drag-to-resize width for the right-hand panel.
  const [asideWidth, setAsideWidth] = useState(ASIDE_DEFAULT_WIDTH);
  const asideResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleAsideResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    asideResizeRef.current = { startX: event.clientX, startWidth: asideWidth };
  };

  const handleAsideResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!asideResizeRef.current) return;
    const delta = asideResizeRef.current.startX - event.clientX;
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
    if (qbConnectionId) dispatch(getInvoiceDetails(invoiceId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceId, qbConnectionId]);

  // Only needed to label the GL account, so skip it when this company's
  // accounts are already in the store instead of refetching on every open.
  const accountsLoadedForCompany = useAppSelector(
    (state) => state.quickBooks.accountsConnectionId === state.quickBooks.qbConnectionId,
  );
  useEffect(() => {
    if (accessToken && !accountsLoadedForCompany) dispatch(fetchQuickBooksAccounts({ accessToken }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, accountsLoadedForCompany]);

  // Tax code names for the rows' Tax column — same guard as InvoiceReviewContentV2.
  useEffect(() => {
    if (accessToken && qbConnectionId && taxCodes.length === 0 && !taxCodesLoading) dispatch(fetchQuickBooksTaxCodes({ accessToken }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, qbConnectionId]);

  // Deleted/missing invoice (e.g. a stale link after deletion) — bounce back
  // to the list instead of leaving the user stuck on an infinite spinner.
  // Keyed on THIS invoice's detail fetch failing, not the shared `error` —
  // a stale error from another invoice thunk would otherwise bounce a valid
  // invoice back to the list before its own fetch even ran.
  const detailsFailed = useAppSelector((state) => state.invoice.invoiceDetailsErrorFor === invoiceId);
  // Only a real 404 means gone; a 429 (already retried once) or other error
  // shows "Try again" below instead of throwing the user off the page (O2).
  const notFound = useAppSelector((state) => detailsFailed && state.invoice.invoiceDetailsErrorStatus === 404);
  useEffect(() => {
    if (!notFound || invoiceObject) return;
    showToast(typeof fetchError === "string" ? fetchError : "This invoice could not be found.", "error");
    router.replace("/invoices");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchError is only the toast text
  }, [notFound, invoiceObject, router]);

  const rawData = invoiceObject?.extractedData;
  const statusHistory = invoiceObject?.statusHistory ?? [];
  const lineItems = rawData?.lineItems ?? [];
  const extraCharges = rawData?.extraCharges ?? [];
  const discounts = rawData?.discounts ?? [];

  const confidenceScore = Number.isFinite(Number(invoiceObject?.confidenceScore))
    ? Math.max(0, Math.min(100, Number(invoiceObject?.confidenceScore)))
    : null;

  const invoiceUrl = invoiceObject ? getDetailInvoiceUrl(invoiceObject) : undefined;
  const previewMimeType = invoiceObject?.file?.mimeType ?? "";
  const isPdf = previewMimeType.includes("pdf") || (invoiceUrl ?? "").toLowerCase().includes(".pdf");
  const driveFileUrl = invoiceObject?.googleDrive?.fileUrl;
  const oneDriveFileUrl = invoiceObject?.oneDrive?.fileUrl;

  const resolvedGlAccount = useMemo(
    () => glAccounts.find((acc) => acc.qbAccountId === String(rawData?.glAccountId ?? "")),
    [glAccounts, rawData?.glAccountId],
  );

  const latestStatus = statusHistory.length > 0 ? statusHistory[statusHistory.length - 1] : null;
  const reasonDisplay = useMemo(() => translateInvoiceReason(latestStatus?.reason), [latestStatus]);

  const handleDeleteInvoice = async () => {
    const confirmed = await confirmDialog({
      title: "Delete this invoice?",
      message: "This will permanently delete the invoice and cannot be undone.",
      confirmLabel: "Delete",
      tone: "destructive",
    });
    if (!confirmed) return;

    const result = await dispatch(deleteInvoice({ invoiceId }));
    if (deleteInvoice.fulfilled.match(result)) {
      showToast("Invoice deleted successfully.", "success");
      router.push("/invoices?type=failed");
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(typeof payload === "string" ? payload : payload?.message || "Failed to delete invoice.", "error");
    }
  };

  // Not `type`: resolveInvoiceDetailType maps processing/unknown statuses to "pending" too.
  const canActOnPending =
    invoiceObject?.postedStatus === "pending" && !invoiceObject?.claimReceipt && !invoiceObject?.expenseClaimId && role !== "contributor";
  const taxCodeById = useMemo(() => new Map(taxCodes.map((code) => [getTaxCodeId(code), code])), [taxCodes]);
  // Direct Post sends the saved data as is, so anything the review screen would
  // recompute or ask about sends the user to Edit instead.
  const directPost = useMemo(() => {
    if (!canActOnPending || !invoiceObject) return null;
    const ready = billReadiness(invoiceObject);
    if (!ready.ok) return { ok: false as const, reason: `${ready.reason} Open Edit to review.` };
    const d = invoiceObject.extractedData;
    if (
      invoiceObject.prepaymentDetected ||
      invoiceObject.fixedAssetDetected ||
      invoiceObject.fixedAssetSuggested ||
      d?.isPrepayment ||
      d?.isFixedAsset
    ) {
      return { ok: false as const, reason: "It may be a prepayment or fixed asset. Open Edit to review." };
    }
    // The server fills an empty tax code from the vendor's mapping, which this screen can't see.
    if (!d?.taxCodeId && (d?.lineItems ?? []).some((l) => !l.taxCodeId)) {
      return { ok: false as const, reason: "Its tax code isn't set. Open Edit to review." };
    }
    if (taxCodesLoading) return { ok: false as const, reason: "Loading tax codes…" };
    if (taxCodesError) return { ok: false as const, reason: "Tax codes couldn't be loaded. Reload the page, or open Edit." };
    const sum = (rows: { amount?: number | string | null }[] = []) => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const tax = computeLineItemsTax(d?.lineItems ?? [], d?.taxCodeId || "", taxCodeById, d?.discounts ?? []);
    const lines = d?.lineItems ?? [];
    // Same formula as the review screen's computedTotal.
    const expected = Math.max(0, roundMoney((lines.length > 0 ? sum(lines) : 0) + tax.tax + sum(d?.extraCharges) - sum(d?.discounts)));
    if (tax.hasUnknownRate) return { ok: false as const, reason: "A tax code's rate isn't known. Re-sync tax codes, or open Edit." };
    if (Math.abs(expected - (Number(d?.totalAmount) || 0)) > 0.01) {
      return { ok: false as const, reason: "The saved totals don't add up. Open Edit to review." };
    }
    return ready;
  }, [canActOnPending, invoiceObject, taxCodeById, taxCodesLoading, taxCodesError]);

  const handlePost = async () => {
    if (!directPost?.ok) return;
    const confirmed = await confirmDialog({
      title: `Post to ${provider.name}?`,
      message: `ScanTrix posts this invoice to ${provider.name} as it is saved.`,
      confirmLabel: `Post to ${provider.name}`,
    });
    if (!confirmed) return;
    const result = await dispatch(postInvoiceToQuickBooks(directPost.payload as Parameters<typeof postInvoiceToQuickBooks>[0]));
    if (postInvoiceToQuickBooks.fulfilled.match(result)) {
      showToast(`Invoice posted to ${provider.name} successfully.`, "success");
    } else {
      const payload = result.payload as { message?: string } | string | undefined;
      showToast(typeof payload === "string" ? payload : payload?.message || `Failed to post invoice to ${provider.name}.`, "error");
    }
    dispatch(getInvoiceDetails(invoiceId));
  };

  const handlePrint = () => {
    if (!invoiceUrl) return;
    const win = window.open(invoiceUrl, "_blank");
    if (win) {
      window.setTimeout(() => {
        try {
          win.print();
        } catch {
          // Cross-origin viewer may refuse print(); the tab stays open to print by hand.
        }
      }, 800);
    }
  };

  // Rows without their own GL/tax inherit the invoice's (same as the review screen's defaults).
  const glNameFor = (row: ItemRow) =>
    safeDetailValue(glAccounts.find((acc) => acc.qbAccountId === String(row.glAccountId || rawData?.glAccountId || ""))?.name);
  const taxNameFor = (fallbackToInvoice: boolean) => (row: ItemRow) => {
    const id = row.taxCodeId || (fallbackToInvoice ? rawData?.taxCodeId : "") || "";
    const code = taxCodes.find((c) => getTaxCodeId(c) === id);
    return code ? getTaxCodeLabel(code) : "—";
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

  const vendorName = safeDetailValue(rawData?.vendorName);
  const invoiceNumber = safeDetailValue(rawData?.invoiceNumber);
  const invoiceDate = safeDetailValue(rawData?.invoiceDate);
  const dueDate = safeDetailValue(rawData?.dueDate);
  const currency = safeDetailValue(rawData?.currency);
  const currencyForAmount = currency === "—" ? "" : currency;
  const amountBeforeTax = formatDetailAmount(rawData?.amountBeforeTax, currencyForAmount);
  const taxAmount = formatDetailAmount(rawData?.taxAmount, currencyForAmount);
  const totalAfterTax = formatDetailAmount(rawData?.totalAmount, currencyForAmount);
  const extraChargesSum = extraCharges.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const discountsSum = discounts.reduce((sum, d) => sum + Math.abs(Number(d.amount) || 0), 0);
  const vendorAddress = safeDetailValue(rawData?.vendorAddress);
  const vendorBankDetails = safeDetailValue(rawData?.bankingDetails);
  const glCode = safeDetailValue(resolvedGlAccount?.name);
  const itemDescriptions = safeDetailValue(rawData?.description);
  const uploadedByName = safeDetailValue(getUserDisplayName(invoiceObject?.uploadedBy));

  const previewHref = invoiceUrl
    ? `/invoices/preview?url=${encodeURIComponent(invoiceUrl)}&mimeType=${encodeURIComponent(previewMimeType)}`
    : null;

  return (
    <div className="w-full">
      {/* Header — kept slim, matching InvoiceReviewContentV2's compact bar. */}
      <div
        className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-[var(--space-sm)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-xs)] sm:px-[var(--space-lg)] sm:py-[var(--space-sm)]"
      >
        <div className="flex items-center gap-[var(--space-sm)]">
          <button
            type="button"
            onClick={() => router.back()}
            className="inline-flex min-h-[44px] items-center gap-[var(--space-xs)] rounded-md px-[var(--space-xs)] py-[var(--space-xs)] text-body-sm font-bold text-content-secondary hover:bg-surface-alt hover:text-content-primary"
          >
            <ChevronLeft size={18} strokeWidth={2.25} />
            Back
          </button>
          <span className="hidden text-border-strong sm:inline">|</span>
          <h1 className="hidden text-caption font-bold uppercase tracking-wide text-content-secondary sm:inline">Invoice Detail</h1>
        </div>

        <div className="flex items-start gap-[var(--space-xs)]">
          {/* Editing (auto/manual) syncs the changes back to the linked
              QuickBooks bill but keeps the invoice under its current status —
              reuses the same review/edit screen a pending invoice posts
              through (InvoiceReviewContentV2), same as v1. */}
          {/* A claim receipt's bill is the whole claim's — never edited from one receipt. */}
          {(((type === "auto" || type === "manual") && !invoiceObject?.claimReceipt) || canActOnPending) && (
            <button
              type="button"
              onClick={() => router.push(`/invoices/${invoiceId}/review`)}
              className="inline-flex h-11 items-center gap-[var(--space-xs)] rounded-md border border-border bg-surface px-[var(--space-sm)] text-caption font-bold text-content-primary hover:bg-surface-alt"
            >
              <Pencil size={14} strokeWidth={2.25} />
              Edit
            </button>
          )}
          {canActOnPending && (
            // The reason Post is off is shown, not only in a tooltip (no hover on touch, none for a screen reader).
            <span className="inline-flex flex-col items-end">
              <button
                type="button"
                onClick={() => void handlePost()}
                disabled={posting || !directPost?.ok}
                aria-describedby={directPost && !directPost.ok ? "post-blocked-reason" : undefined}
                className="h-11 rounded-md bg-accent px-[var(--space-md)] text-caption font-bold text-accent-ink hover:bg-accent-hover disabled:opacity-45"
              >
                {posting ? "Posting…" : `Post to ${provider.name}`}
              </button>
              {directPost && !directPost.ok && (
                <span id="post-blocked-reason" className="mt-[var(--space-xs)] max-w-[18rem] text-right text-caption text-content-primary">
                  {directPost.reason}
                </span>
              )}
            </span>
          )}
          {type === "failed" && (
            <button
              type="button"
              onClick={() => void handleDeleteInvoice()}
              disabled={deleting}
              className="inline-flex h-11 items-center gap-[var(--space-xs)] rounded-md border border-status-danger-border bg-status-danger-bg px-[var(--space-sm)] text-caption font-bold text-status-danger-text disabled:opacity-45"
            >
              <Trash2 size={14} strokeWidth={2.25} />
              {deleting ? "Deleting…" : "Delete"}
            </button>
          )}
        </div>
      </div>

      {/* Same three blocks as InvoiceReviewContentV2: (1) fields up to
          Financial Summary beside the scanned copy, (2) line items and extra
          charges at full width, (3) vendor, descriptions, bank and history.
          The scan column fills row 1's height but never sets it. */}
      <div
        style={{ "--v2-aside-w": `${asideWidth}px` } as CSSProperties}
        className="flex flex-col gap-[var(--space-md)] p-[var(--space-md)] sm:gap-[var(--space-lg)] sm:p-[var(--space-lg)] lg:grid lg:grid-cols-[minmax(0,1fr)_auto_var(--v2-aside-w)]"
      >
        <div className="flex min-w-0 flex-col gap-[var(--space-md)]">
          {/* Hero */}
          <InvoiceHeroCard
            themeClasses={theme}
            badgeVariant={theme.badgeVariant}
            badgeLabel={theme.label}
            confidenceScore={confidenceScore}
            realmId={realmId}
            vendorName={vendorName}
            invoiceNumber={invoiceNumber !== "—" ? invoiceNumber : null}
            invoiceDate={invoiceDate !== "—" ? invoiceDate : null}
            dueDate={dueDate !== "—" ? dueDate : null}
            totalAmountDisplay={totalAfterTax}
            reason={
              type === "failed" && reasonDisplay
                ? {
                    title: "Why this failed",
                    message: reasonDisplay.message,
                  }
                : null
            }
          />

          {/* Invoice Information */}
          <SectionCard title="Invoice Information">
            <DetailRow label="Invoice Number" value={invoiceNumber} />
            <DetailRow label="Invoice Date" value={invoiceDate} />
            <DetailRow label="Due Date" value={dueDate} />
            <DetailRow label="Currency" value={currency} />
            <DetailRow label="GL Code / Category" value={glCode} />
            <DetailRow label="Posted By" value={uploadedByName} isLast />
          </SectionCard>

          {invoiceObject && <InvoicePrepaymentCard invoice={invoiceObject} />}

          {/* Financial Summary */}
          <SectionCard title="Financial Summary" defaultOpen={false}>
            <DetailRow label="Before Tax" value={amountBeforeTax} />
            {/* Same rows as the review screen's summary: shown only when non-zero. */}
            {extraChargesSum > 0 && <DetailRow label="Extra Charges" value={`+ ${formatDetailAmount(extraChargesSum, currencyForAmount)}`} />}
            {discountsSum > 0 && <DetailRow label="Discounts" value={`− ${formatDetailAmount(discountsSum, currencyForAmount)}`} />}
            <DetailRow label="Tax" value={taxAmount} />
            <DetailRow label="Total" value={totalAfterTax} highlight highlightClassName={theme.text} isLast />
          </SectionCard>
        </div>

        {/* Column-width drag handle for the Scanned Copy column. */}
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
          className="hidden shrink-0 cursor-col-resize touch-none items-center justify-center self-stretch rounded-md bg-surface-alt hover:bg-border lg:flex lg:w-2"
        >
          <span className="h-10 w-1 rounded-full bg-border-strong" />
        </div>

        <div ref={scanColumnRef} className="relative min-w-0">
          {/* Scanned copy — on lg it's pinned inside this column, so it can be
              resized up to row 1's height but never makes row 1 taller. */}
          <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-sm lg:absolute lg:inset-x-0 lg:top-0 lg:max-h-full">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-[var(--space-md)] gap-y-[var(--space-xs)] border-b border-border bg-page px-[var(--space-md)] py-[var(--space-sm)]">
              <span className="text-caption font-bold uppercase tracking-wide text-content-secondary">Scanned Copy</span>
              <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
                {!isPdf && invoiceUrl && (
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
                    <span className="w-9 text-center text-caption font-semibold text-content-secondary">{Math.round(scanZoom * 100)}%</span>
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
                {invoiceUrl && (
                  <a href={invoiceUrl} download target="_blank" rel="noopener noreferrer" aria-label="Download scanned copy" className="text-content-secondary hover:text-accent">
                    <Download size={16} strokeWidth={2} />
                  </a>
                )}
                {invoiceUrl && (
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
                {/* Always in the header (not the resizable box below), so
                    it's still reachable after dragging the panel to its max
                    height. */}
                <button
                  type="button"
                  onClick={handleToggleScanPanelMaximize}
                  aria-label={isScanPanelMaximized ? "Restore scanned copy size" : "Maximize scanned copy"}
                  title={isScanPanelMaximized ? "Restore size" : "Maximize"}
                  className="text-content-secondary hover:text-accent"
                >
                  {isScanPanelMaximized ? <Minimize2 size={14} strokeWidth={2} /> : <Maximize2 size={14} strokeWidth={2} />}
                </button>
                <button
                  type="button"
                  onClick={resetScanPanel}
                  aria-label="Reset scanned copy size"
                  title="Reset size"
                  className="text-content-secondary hover:text-accent"
                >
                  <RotateCcw size={14} strokeWidth={2} />
                </button>
              </div>
            </div>

            <div
              style={{ height: scanPanelHeight }}
              className={`relative min-h-0 bg-page ${scanZoom > 1 ? "overflow-auto" : "overflow-hidden"}`}
            >
              {scanLoading && invoiceUrl && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Spinner size="md" />
                </div>
              )}
              {invoiceUrl ? (
                isPdf ? (
                  <iframe src={invoiceUrl} title="Invoice scan" className="h-full w-full border-none" onLoad={() => setScanLoading(false)} />
                ) : scanZoom > 1 ? (
                  // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote S3 URL, not a static local asset next/image can optimize.
                  <img
                    src={invoiceUrl}
                    alt="Invoice scan"
                    style={{ width: `${scanZoom * 100}%`, maxWidth: "none" }}
                    onLoad={() => setScanLoading(false)}
                    onError={() => setScanLoading(false)}
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote S3 URL, not a static local asset next/image can optimize.
                  <img
                    src={invoiceUrl}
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

            {/* Drag to minimize/maximize the scanned copy, clamped between
                SCAN_PANEL_MIN_HEIGHT and SCAN_PANEL_MAX_HEIGHT. */}
            <div
              onPointerDown={handleScanResizeStart}
              onPointerMove={handleScanResizeMove}
              onPointerUp={handleScanResizeEnd}
              onPointerCancel={handleScanResizeEnd}
              onDoubleClick={resetScanPanel}
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize scanned copy"
              title="Drag to resize · double-click to reset"
              className="flex h-3 shrink-0 cursor-ns-resize touch-none items-center justify-center border-t border-border bg-page hover:bg-surface-alt"
            >
              <span className="h-1 w-10 rounded-full bg-border-strong" />
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-[var(--space-md)] lg:col-span-3">
          <ItemRowsCard
            title="Line Items"
            emptyText="No line items."
            rows={lineItems}
            withTax
            withQty
            glName={glNameFor}
            taxName={taxNameFor(true)}
            amount={(v) => formatDetailAmount(v, currencyForAmount)}
            amountClassName="text-content-primary"
          />
          {extraCharges.length > 0 && (
            <ItemRowsCard
              title="Extra Charges"
              rows={extraCharges}
              glName={glNameFor}
              taxName={taxNameFor(false)}
              amount={(v) => formatDetailAmount(v, currencyForAmount)}
              amountClassName={theme.text}
            />
          )}
          {discounts.length > 0 && (
            <ItemRowsCard
              title="Discounts"
              rows={discounts}
              withTax
              glName={glNameFor}
              taxName={taxNameFor(false)}
              amount={(v) => formatDetailAmount(v, currencyForAmount)}
              amountClassName="text-status-success-text"
            />
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-[var(--space-md)] lg:col-span-3">
          {/* Vendor Details */}
          <SectionCard title="Vendor Details" defaultOpen={false}>
            <div className="border-b border-border px-[var(--space-md)] py-[var(--space-sm)]">
              <p className="text-body-sm font-medium text-content-secondary">Vendor Address</p>
              <p className="mt-[var(--space-xs)] whitespace-pre-line break-words text-body-sm text-content-primary">{vendorAddress}</p>
            </div>
            <div className="px-[var(--space-md)] py-[var(--space-sm)]">
              <p className="text-body-sm font-medium text-content-secondary">Bank &amp; Wire Details</p>
              <p className="mt-[var(--space-xs)] whitespace-pre-line break-words text-body-sm text-content-primary">{vendorBankDetails}</p>
            </div>
          </SectionCard>

          {/* Item Description Notes */}
          <SectionCard
            title="Item Description Notes"
            badge={<StickyNote size={14} strokeWidth={2} className="text-content-muted" />}
            defaultOpen={false}
          >
            <p className="whitespace-pre-line break-words px-[var(--space-md)] py-[var(--space-md)] text-body-sm text-content-primary">{itemDescriptions}</p>
          </SectionCard>

          <BankInsightsCard invoiceId={invoiceId} />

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
        </div>
      </div>
    </div>
  );
}
