// Invoice list grouping (#28) and duplicate copies (#26): src/lib/invoiceListRows.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { buildListRows, duplicateGroups, failedDuplicateIds, keepRejects, type ListRow } from "@/lib/invoiceListRows";

const NOW = new Date("2026-12-20T12:00:00Z").getTime();
const RECENT = "2026-12-10T00:00:00Z";
const OLD = "2026-09-01T00:00:00Z";

function inv(_id: string, postedStatus: string, changedAt: string, extra: Partial<InvoiceRecord> = {}): InvoiceRecord {
  return { _id, postedStatus, statusHistory: [{ postedStatus, changedAt }], ...extra };
}

const opts = (o: Partial<Parameters<typeof buildListRows>[1]> = {}) => ({
  now: NOW,
  collapseAuto: true,
  expanded: new Set<string>(),
  expandAll: false,
  ...o,
});

// "id" for an invoice row (prefixed with ">" when inside a group), "[key N]" for a group row.
const shape = (rows: ListRow[]) =>
  rows.map((r) => (r.kind === "group" ? `[${r.key} ${r.count}]` : `${r.depth ? ">" : ""}${r.invoice._id}`));

describe("invoice list rows", () => {
  it("keeps an old pending invoice in the main list", () => {
    assert.deepEqual(shape(buildListRows([inv("p", "pending", OLD)], opts())), ["p"]);
  });

  it("puts a rejected invoice from today in Rejected", () => {
    const rejected = inv("r", "failed", RECENT, { rejectedAt: RECENT });
    assert.deepEqual(shape(buildListRows([rejected], opts())), ["[rejected 1]"]);
  });

  it("puts auto, manual and failed invoices older than 2 months in Older", () => {
    const list = [inv("a", "auto", OLD), inv("m", "manual", OLD), inv("f", "failed", OLD), inv("m2", "manual", RECENT)];
    assert.deepEqual(shape(buildListRows(list, opts())), ["m2", "[older 3]"]);
  });

  it("collapses recent auto-posted invoices only when collapseAuto is set", () => {
    const list = [inv("a", "auto", RECENT)];
    assert.deepEqual(shape(buildListRows(list, opts())), ["[auto 1]"]);
    assert.deepEqual(shape(buildListRows(list, opts({ collapseAuto: false }))), ["a"]);
  });

  it("lists an open group's members right below it at depth 1, in input order", () => {
    const list = [inv("o2", "manual", "2026-08-01T00:00:00Z"), inv("p", "pending", RECENT), inv("o1", "auto", OLD)];
    const rows = buildListRows(list, opts({ expanded: new Set(["older"]) }));
    assert.deepEqual(shape(rows), ["p", "[older 2]", ">o2", ">o1"]);
    assert.equal(rows[1].kind === "group" && rows[1].open, true);
  });

  it("opens every group with expandAll", () => {
    const list = [inv("a", "auto", RECENT), inv("o", "failed", OLD), inv("r", "failed", RECENT, { rejectedAt: RECENT })];
    assert.deepEqual(shape(buildListRows(list, opts({ expandAll: true }))), ["[auto 1]", ">a", "[older 1]", ">o", "[rejected 1]", ">r"]);
  });

  it("puts groups at the end in a fixed order and drops empty ones", () => {
    const list = [
      inv("r", "failed", OLD, { rejectedAt: OLD }),
      inv("o", "manual", OLD),
      inv("p", "pending", RECENT),
      inv("a", "auto", RECENT),
    ];
    assert.deepEqual(shape(buildListRows(list, opts())), ["p", "[auto 1]", "[older 1]", "[rejected 1]"]);
    assert.deepEqual(shape(buildListRows([inv("p", "pending", RECENT)], opts())), ["p"]);
  });
});

// An invoice as scanned: number, vendor name and total.
function scan(_id: string, postedStatus: string, number: string, vendorName: string, totalAmount: number, changedAt = RECENT, extra: Partial<InvoiceRecord> = {}) {
  return inv(_id, postedStatus, changedAt, { extractedData: { invoiceNumber: number, vendorName, totalAmount }, ...extra });
}
const ids = (groups: InvoiceRecord[][]) => groups.map((g) => g.map((i) => i._id));
const failedDup = (_id: string, number: string, vendorName: string, total: number) => ({
  ...scan(_id, "failed", number, vendorName, total),
  statusHistory: [{ postedStatus: "failed", changedAt: RECENT, reason: "Duplicate invoice — 'X' already exists under this vendor with status 'pending'" }],
});

describe("duplicate invoices", () => {
  it("groups the same number and amount under different scanned names", () => {
    const list = [scan("a", "pending", "INV-1", "Anthropic", 20), scan("b", "pending", "inv-1 ", "Anthropic, PBC", 20)];
    assert.deepEqual(ids(duplicateGroups(list)), [["a", "b"]]);
  });

  it("does not group the same number from a different vendor with a different amount", () => {
    const list = [scan("a", "pending", "1001", "Celonis", 20), scan("b", "pending", "1001", "Heygen", 35)];
    assert.deepEqual(duplicateGroups(list), []);
  });

  it("never groups two vendors with the same number and total", () => {
    const named = [scan("a", "pending", "1001", "Celonis", 100), scan("b", "pending", "1001", "Heygen", 100)];
    assert.deepEqual(duplicateGroups(named), []);
    const linked = [
      scan("a", "pending", "1001", "Acme", 100, RECENT, { vendor: { vendorDbId: "v1" } }),
      scan("b", "pending", "1001", "Acme", 100, RECENT, { vendor: { vendorDbId: "v2" } }),
    ];
    assert.deepEqual(duplicateGroups(linked), []);
  });

  it("never groups an empty number", () => {
    const list = [scan("a", "pending", "", "X Corp", 20), scan("b", "pending", "  ", "X Corp", 20)];
    assert.deepEqual(duplicateGroups(list), []);
  });

  it("never groups a claim receipt", () => {
    const list = [scan("a", "pending", "7", "Uber", 12), scan("b", "manual", "7", "Uber", 12, RECENT, { claimReceipt: true })];
    assert.deepEqual(duplicateGroups(list), []);
  });

  it("hides a failed duplicate while its original is live, not once the original is rejected", () => {
    const live = [scan("o", "manual", "INV-9", "Acme", 50), failedDup("f", "INV-9", "Acme", 50)];
    assert.deepEqual([...failedDuplicateIds(live)], ["f"]);
    const rejected = [scan("o", "failed", "INV-9", "Acme", 50, RECENT, { rejectedAt: RECENT }), failedDup("f", "INV-9", "Acme", 50)];
    assert.deepEqual([...failedDuplicateIds(rejected)], []);
  });

  it("represents a posted + pending group by the pending copy, in main, even when old", () => {
    const list = [scan("posted", "manual", "INV-3", "X Corp", 9, OLD), scan("copy", "pending", "INV-3", "X", 9, OLD)];
    const rows = buildListRows(list, opts());
    assert.deepEqual(shape(rows), ["copy"]);
    const row = rows[0];
    assert.ok(row.kind === "invoice" && row.copies === 2 && row.invoice.postedStatus === "pending");
  });

  it("represents a group with no pending copy by the posted one, and lists every copy when open", () => {
    const list = [failedDup("f", "INV-4", "Acme", 5), scan("p", "manual", "INV-4", "Acme", 5)];
    const closed = buildListRows(list, opts());
    assert.deepEqual(shape(closed), ["p"]);
    const dupKey = closed[0].kind === "invoice" ? closed[0].dupKey : "";
    assert.deepEqual(shape(buildListRows(list, opts({ expanded: new Set([`d:${dupKey}`]) }))), ["p", ">f", ">p"]);
  });

  it("only lets a posted copy be kept when one exists, and rejects only pending copies", () => {
    const posted = scan("p", "manual", "5", "Acme", 1);
    const pending = scan("q", "pending", "5", "Acme", 1);
    const failed = failedDup("f", "5", "Acme", 1);
    const cluster = [posted, pending, failed];
    assert.deepEqual(keepRejects(posted, cluster).map((i) => i._id), ["q"]);
    assert.deepEqual(keepRejects(pending, cluster), []);
    assert.deepEqual(keepRejects(failed, [pending, failed]), []);
  });
});
