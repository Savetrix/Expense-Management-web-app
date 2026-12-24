// Hosts /invoices/preview may show: the API's invoice bucket (L-35). Comma-separated override per environment.
export const DEFAULT_INVOICE_FILE_HOSTS = ["scantrix-uploads.s3.ap-south-1.amazonaws.com", "scantrix-uploads.s3.amazonaws.com"];
const fromEnv = (process.env.NEXT_PUBLIC_INVOICE_FILE_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
const INVOICE_FILE_HOSTS = fromEnv.length ? fromEnv : DEFAULT_INVOICE_FILE_HOSTS;

export const isInvoiceFileUrl = (raw: string, hosts: string[] = INVOICE_FILE_HOSTS): boolean => {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
};
