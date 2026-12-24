"use client";

import { Upload } from "lucide-react";
import { ChangeEvent, DragEvent, useRef, useState } from "react";

import { Spinner } from "@/components/ui/Spinner";

// Moved from DashboardContentV2 (30 Nov) so the Invoices screen can show the
// same upload box. Unchanged, except the label now says the real limit (10).
export const MAX_UPLOAD_FILES = 10;
/** What POST /invoices accepts (Scantrix_API invoice.upload.middleware.js). Drag-and-drop ignores this; the API skips other files and reports them. */
export const UPLOAD_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif";

export function InvoiceDropzoneV2({
  uploading,
  progressLabel,
  onFilesSelected,
  compact = false,
}: {
  uploading: boolean;
  progressLabel?: string;
  onFilesSelected: (files: File[]) => void;
  /** Shorter on phones, so the list below isn't pushed off the screen (Invoices top row). */
  compact?: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  const openPicker = () => {
    if (!uploading) fileInputRef.current?.click();
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) onFilesSelected(files);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length > 0) onFilesSelected(files);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Upload invoices — drag and drop or click to browse, up to ${MAX_UPLOAD_FILES} at a time`}
      onClick={openPicker}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openPicker();
        }
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`flex ${compact ? "min-h-[160px] md:min-h-[250px]" : "min-h-[250px]"} flex-1 cursor-pointer flex-col items-center justify-center gap-[var(--space-sm)] rounded-lg border-2 border-dashed p-[var(--space-xl)] text-center shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        dragActive
          ? "border-accent bg-accent-bg"
          : "border-border-strong hover:border-accent hover:bg-accent-bg"
      } ${uploading ? "pointer-events-none opacity-70" : ""}`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={UPLOAD_ACCEPT}
        multiple
        className="hidden"
        disabled={uploading}
        onChange={handleChange}
      />
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent shadow-sm">
        {uploading ? (
          <Spinner size="md" />
        ) : (
          <Upload size={26} strokeWidth={2.25} className="text-white" />
        )}
      </span>
      <p className="text-body font-bold text-text-primary">
        {uploading
          ? progressLabel || "Uploading…"
          : "Drag & drop your invoices"}
      </p>
      <p className="text-body-sm text-text-secondary">
        {uploading
          ? "This won't take long."
          : `or click to browse — PDF or photo, up to ${MAX_UPLOAD_FILES} at a time`}
      </p>
    </div>
  );
}
