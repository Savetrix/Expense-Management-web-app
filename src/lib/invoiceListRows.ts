// Rows for the invoice list (#28): pending and recent invoices stay as rows,
// rejected, old and (on All) recent auto-posted ones fold into expandable
// group rows at the end. Copies of one invoice (#26) fold into one row too.
// Pure, so the list and its tests share it.
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { isRejectedInvoice } from "@/lib/outcomeMix";
import { sameVendorName } from "@/lib/suggestions/invoicePicks";
import { OLDER_AFTER_DAYS, isOlderInvoice } from "@/components/v2/invoices/olderInvoices";

export type GroupKey = "auto" | "older" | "rejected";

export type ListRow =
  | {
      kind: "invoice";
      invoice: InvoiceRecord;
      depth: 0 | 1 | 2;
      /** On a duplicate group's representative row. */
      copies?: number;
      dupKey?: string;
      /** On each listed member of an open duplicate group: the whole group. */
      cluster?: InvoiceRecord[];
    }
  | { kind: "group"; key: GroupKey; label: string; count: number; open: boolean };

const GROUP_LABELS: Record<GroupKey, string> = {
  auto: "Auto-posted",
  older: `Older than ${OLDER_AFTER_DAYS} days`,
  rejected: "Rejected",
};

// Last status change (what the Received column shows), else invoice date, else upload.
export function invoiceTimestamp(invoice: InvoiceRecord): number {
  const history = invoice.statusHistory;
  const latest = history && history.length > 0 ? history[history.length - 1] : undefined;
  const dateStr = latest?.changedAt || invoice.extractedData?.invoiceDate || invoice.createdAt;
  if (!dateStr) return 0;
  const parsed = new Date(dateStr).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

const dupNumber = (inv: InvoiceRecord) =>
  (inv.normalizedInvoiceNumber || inv.extractedData?.invoiceNumber || "").trim().toLowerCase();

const firstWord = (name: string) => name.toLowerCase().match(/[\p{L}\p{N}]+/u)?.[0] ?? "";

// Never across vendors: two vendors can share a number and a total, and "Keep
// this one" rejects the others for good. Same total only joins names that
// start alike ("Anthropic" / "Anthropic, PBC").
function isCopy(a: InvoiceRecord, b: InvoiceRecord): boolean {
  const va = a.vendor?.vendorDbId;
  const vb = b.vendor?.vendorDbId;
  if (va && vb) return va === vb;
  const na = a.extractedData?.vendorName || "";
  const nb = b.extractedData?.vendorName || "";
  if (sameVendorName(na, nb)) return true;
  const ta = a.extractedData?.totalAmount;
  const tb = b.extractedData?.totalAmount;
  const sameTotal = typeof ta === "number" && typeof tb === "number" && Math.round(ta * 100) === Math.round(tb * 100);
  return sameTotal && firstWord(na) !== "" && firstWord(na) === firstWord(nb);
}

// A copy the pipeline failed on upload because the number already existed (raw
// reason: the list shows a translated one).
export function isFailedDuplicate(inv: InvoiceRecord): boolean {
  if (inv.postedStatus !== "failed" || isRejectedInvoice(inv)) return false;
  const last = inv.statusHistory?.[inv.statusHistory.length - 1];
  return !!last?.reason?.startsWith("Duplicate invoice");
}

/** Clusters of 2+ copies: same number and same vendor (linked vendor, else name, or same total and first word). Rejected invoices and claim receipts never group. */
export function duplicateGroups(list: InvoiceRecord[]): InvoiceRecord[][] {
  const byNumber = new Map<string, InvoiceRecord[]>();
  for (const inv of list) {
    const num = dupNumber(inv);
    if (!num || isRejectedInvoice(inv) || inv.claimReceipt || inv.expenseClaimId) continue;
    const bucket = byNumber.get(num);
    if (bucket) bucket.push(inv);
    else byNumber.set(num, [inv]);
  }
  const groups: InvoiceRecord[][] = [];
  for (const bucket of byNumber.values()) {
    // Connected components: a copy of a copy is in the same group.
    const seen = new Set<InvoiceRecord>();
    for (const start of bucket) {
      if (seen.has(start)) continue;
      seen.add(start);
      const group = [start];
      for (let i = 0; i < group.length; i++) {
        for (const other of bucket) {
          if (!seen.has(other) && isCopy(group[i], other)) {
            seen.add(other);
            group.push(other);
          }
        }
      }
      const inGroup = new Set(group);
      if (group.length > 1) groups.push(bucket.filter((inv) => inGroup.has(inv)));
    }
  }
  return groups;
}

/** Failed duplicates to hide: only while their group still has a copy that is not one. */
export function failedDuplicateIds(list: InvoiceRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const group of duplicateGroups(list)) {
    if (!group.some((inv) => !isFailedDuplicate(inv))) continue;
    group.filter(isFailedDuplicate).forEach((inv) => ids.add(inv._id));
  }
  return ids;
}

const isPosted = (inv: InvoiceRecord) => inv.postedStatus === "auto" || inv.postedStatus === "manual";

/** The pending copies 'Keep this one' rejects; empty when this copy can't be kept (failed, or another is posted) or nothing would change. */
export function keepRejects(member: InvoiceRecord, cluster: InvoiceRecord[]): InvoiceRecord[] {
  // A failed copy can't be posted, so keeping it would leave nothing postable.
  if (member.postedStatus !== "pending" && !isPosted(member)) return [];
  if (!isPosted(member) && cluster.some(isPosted)) return [];
  return cluster.filter((inv) => inv !== member && inv.postedStatus === "pending");
}

const newest = (list: InvoiceRecord[]) =>
  list.reduce<InvoiceRecord | undefined>((best, inv) => (!best || invoiceTimestamp(inv) > invoiceTimestamp(best) ? inv : best), undefined);

// Pending first so the collapsed row reads Pending (matching the Pending tile), then posted.
function representative(group: InvoiceRecord[]): InvoiceRecord {
  return (
    newest(group.filter((i) => i.postedStatus === "pending")) ??
    newest(group.filter(isPosted)) ??
    newest(group)!
  );
}

export function buildListRows(
  sorted: InvoiceRecord[],
  opts: { now: number; collapseAuto: boolean; expanded: Set<string>; expandAll: boolean },
): ListRow[] {
  // Each copy group shows as its representative only; the copies list under it when open.
  const groupOfRep = new Map<InvoiceRecord, InvoiceRecord[]>();
  const hiddenCopies = new Set<InvoiceRecord>();
  for (const group of duplicateGroups(sorted)) {
    const rep = representative(group);
    groupOfRep.set(rep, group);
    group.forEach((inv) => inv !== rep && hiddenCopies.add(inv));
  }
  const pushInvoice = (rows: ListRow[], invoice: InvoiceRecord, depth: 0 | 1) => {
    const group = groupOfRep.get(invoice);
    if (!group) {
      rows.push({ kind: "invoice", invoice, depth });
      return;
    }
    const dupKey = group.map((i) => i._id).sort()[0];
    rows.push({ kind: "invoice", invoice, depth, copies: group.length, dupKey });
    if (opts.expandAll || opts.expanded.has(`d:${dupKey}`)) {
      const memberDepth = depth === 0 ? 1 : 2;
      group.forEach((member) => rows.push({ kind: "invoice", invoice: member, depth: memberDepth, cluster: group }));
    }
  };

  const rows: ListRow[] = [];
  const groups: Record<GroupKey, InvoiceRecord[]> = { auto: [], older: [], rejected: [] };
  for (const invoice of sorted) {
    if (hiddenCopies.has(invoice)) continue;
    const status = invoice.postedStatus;
    if (isRejectedInvoice(invoice)) groups.rejected.push(invoice);
    else if (status !== "auto" && status !== "manual" && status !== "failed") pushInvoice(rows, invoice, 0);
    // Saurabh's rule (19 Dec, olderInvoices.ts): settled and last changed over 30 days ago.
    else if (isOlderInvoice(invoice, invoiceTimestamp(invoice), opts.now)) groups.older.push(invoice);
    else if (status === "auto" && opts.collapseAuto) groups.auto.push(invoice);
    else pushInvoice(rows, invoice, 0);
  }

  for (const key of ["auto", "older", "rejected"] as const) {
    const members = groups[key];
    if (members.length === 0) continue;
    const open = opts.expandAll || opts.expanded.has(key);
    rows.push({ kind: "group", key, label: GROUP_LABELS[key], count: members.length, open });
    if (open) members.forEach((invoice) => pushInvoice(rows, invoice, 1));
  }
  return rows;
}
