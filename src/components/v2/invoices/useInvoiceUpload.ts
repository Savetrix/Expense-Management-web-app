"use client";

import { useCallback, useEffect, useState } from "react";

import { showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { getInvoices, scanInvoice } from "@/store/invoice/invoiceApi";

import { MAX_UPLOAD_FILES } from "./InvoiceDropzone";

/**
 * Uploading invoices for scanning — moved verbatim from DashboardContentV2's
 * uploadFiles (30 Nov) so the Dashboard and the Invoices top row share it.
 * `syncInvoices` reloads the list 1.5 s after an upload.
 */
export function useInvoiceUpload(syncInvoices: () => unknown) {
  const dispatch = useAppDispatch();
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const [uploading, setUploading] = useState(false);
  const [uploadCount, setUploadCount] = useState<number | null>(null);

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (!qbConnectionId) {
        showToast("Please connect your accounting software (QuickBooks or Xero) before scanning invoices.", "error");
        return;
      }

      if (files.length > MAX_UPLOAD_FILES) {
        showToast(`You can upload up to ${MAX_UPLOAD_FILES} invoices at a time. Please select ${MAX_UPLOAD_FILES} or fewer.`, "error");
        return;
      }

      setUploading(true);
      setUploadCount(files.length);
      try {
        const result = await dispatch(scanInvoice({ files, qbId: qbConnectionId }));
        if (!scanInvoice.fulfilled.match(result)) {
          const payload = result.payload;
          showToast(typeof payload === "string" ? payload : "Invoice upload failed.", "error");
        } else {
          const failed = (result.payload as { data?: { failed?: { fileName?: string; message?: string }[] } })?.data?.failed;
          if (failed && failed.length > 0) {
            showToast(
              `${failed.length} of ${files.length} file(s) failed: ${failed.map((f) => f.fileName || "unknown file").join(", ")}. The rest were uploaded.`,
              "error",
            );
          }
        }
        setTimeout(syncInvoices, 1500);
      } finally {
        setUploading(false);
        setUploadCount(null);
      }
    },
    [dispatch, qbConnectionId, syncInvoices],
  );

  const progressLabel = uploadCount ? `Uploading ${uploadCount} invoice${uploadCount === 1 ? "" : "s"}…` : undefined;
  return { uploading, progressLabel, uploadFiles };
}

/**
 * While any invoice is still "processing", reload the list every 3 s (moved
 * from DashboardContentV2, 30 Nov). Pass a stable `onPolled` (useCallback).
 */
export function useProcessingPoll(onPolled?: () => void) {
  const dispatch = useAppDispatch();
  // Keyed on the boolean, not the invoices array, so each poll's new array
  // doesn't tear the interval down and rebuild it every tick.
  const hasProcessing = useAppSelector((state) => state.invoice.invoices.some((invoice) => invoice.postedStatus === "processing"));
  useEffect(() => {
    if (!hasProcessing) return;
    const interval = setInterval(async () => {
      // Nobody's looking at a hidden tab — pick back up on the next tick
      // after it's visible again.
      if (document.visibilityState === "hidden") return;
      await dispatch(getInvoices({ background: true }));
      onPolled?.();
    }, 3000);
    return () => clearInterval(interval);
  }, [hasProcessing, dispatch, onPolled]);
}
