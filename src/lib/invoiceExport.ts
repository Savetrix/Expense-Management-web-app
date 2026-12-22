// Invoice list export (#6): the CSV the list downloads and the email the
// /api/invoices/email-list route sends. Pure, so both share it and it is tested.
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { isRejectedInvoice } from "@/lib/outcomeMix";
import {
  INVOICE_STATUS_THEME,
  formatInvoiceDate,
  getInvoiceFailureReason,
  getInvoicePostedDate,
  getInvoiceStatus,
  getUserDisplayName,
} from "@/lib/invoiceDisplay";

export const EMAIL_ROW_CAP = 500;

const HEADER = ["Vendor", "Invoice #", "Invoice date", "Due date", "Status", "Amount", "Currency", "Received", "Uploaded by", "Reason"];

// A cell starting with = + - @ would run as a formula in Excel; plain numbers (a negative amount) stay numbers.
const guard = (cell: string) => (/^[=+\-@\t\r]/.test(cell) && !/^-?\d+(\.\d+)?$/.test(cell) ? `'${cell}` : cell);

/** Every cell quoted, so commas, quotes and newlines survive. */
export function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => `"${guard(cell).replace(/"/g, '""')}"`).join(",")).join("\r\n");
}

const day = (date?: string | null) => (date ? formatInvoiceDate(date) : "");

/** Header plus one row per invoice, in the order given. */
export function invoiceExportRows(invoices: InvoiceRecord[]): string[][] {
  return [
    HEADER,
    ...invoices.map((inv) => {
      const data = inv.extractedData;
      return [
        data?.vendorName ?? "",
        data?.invoiceNumber ?? "",
        day(data?.invoiceDate),
        day(data?.dueDate),
        isRejectedInvoice(inv) ? "Rejected" : INVOICE_STATUS_THEME[getInvoiceStatus(inv.postedStatus)].label,
        typeof data?.totalAmount === "number" ? data.totalAmount.toFixed(2) : "",
        data?.currency ?? "",
        getInvoicePostedDate(inv),
        getUserDisplayName(inv.uploadedBy),
        getInvoiceFailureReason(inv),
      ];
    }),
  ];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** `rows` is invoiceExportRows output (header first) for at most EMAIL_ROW_CAP invoices; `total` is how many were asked for. */
export function invoiceListEmail(args: { companyName: string; senderName: string; note: string; rows: string[][]; total: number }) {
  const [header, ...body] = args.rows;
  const noun = `invoice${args.total === 1 ? "" : "s"}`;
  const intro = `${args.senderName} sent you a list of ${args.total} ${noun} from ${args.companyName}.`;
  const capLine = body.length < args.total ? `Showing the first ${body.length} of ${args.total}.` : "";
  const text = [
    intro,
    ...(args.note ? ["", `Note: ${args.note}`] : []),
    "",
    header.join(" | "),
    ...body.map((row) => row.join(" | ")),
    ...(capLine ? ["", capLine] : []),
    "",
    "ScanTrix",
  ].join("\n");
  const cell = (tag: "th" | "td", c: string) => `<${tag} style="border:1px solid #ddd;padding:4px 8px;text-align:left">${esc(c)}</${tag}>`;
  const html =
    `<p>${esc(intro)}</p>` +
    (args.note ? `<p>Note: ${esc(args.note)}</p>` : "") +
    `<table style="border-collapse:collapse;font-size:13px"><thead><tr>${header.map((c) => cell("th", c)).join("")}</tr></thead>` +
    `<tbody>${body.map((row) => `<tr>${row.map((c) => cell("td", c)).join("")}</tr>`).join("")}</tbody></table>` +
    (capLine ? `<p>${esc(capLine)}</p>` : "");
  return { subject: `${args.total} ${noun} from ${args.companyName}`, text, html };
}
