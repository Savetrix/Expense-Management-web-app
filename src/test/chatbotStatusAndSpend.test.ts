// list_invoices' status filter: the backend reads `postedStatus` and ignores
// `status`, so sending `status` returned every invoice (H-11).
//
// Run with: npm test
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import axios from "axios";

import { listInvoices, summarizeSpend } from "../lib/chatbot/tools";

const originalGet = axios.get;
afterEach(() => {
  axios.get = originalGet;
});

describe("list_invoices status filter", () => {
  it("sends postedStatus, and totalMatched counts only the matching invoices", async () => {
    const rows = ["pending", "auto", "pending", "manual", "pending"].map((postedStatus, i) => ({
      _id: `i${i}`,
      postedStatus,
    }));
    const seen: Record<string, unknown>[] = [];
    // Mirrors the backend: filters by postedStatus only when it is present.
    axios.get = (async (_url: string, config?: { params?: Record<string, unknown> }) => {
      const params = config?.params ?? {};
      seen.push(params);
      const invoices = params.postedStatus ? rows.filter((r) => r.postedStatus === params.postedStatus) : rows;
      return { data: { data: { invoices, pagination: { totalPages: 1 } } } };
    }) as typeof axios.get;

    const result = await listInvoices("t", "qb", { status: "pending" });

    assert.equal(seen.length, 1);
    assert.equal(seen[0].postedStatus, "pending");
    assert.ok(!("status" in seen[0]));
    assert.equal(result.totalMatched, 3);
  });
});

// M-32: spend counts only posted invoices (auto + manual) unless a status is
// passed, like the dashboard; a failed duplicate or a pending scan isn't spend.
describe("summarize_spend scope", () => {
  const rows = (
    [
      ["1", "auto", 100, "A"],
      ["2", "manual", 50, "B"],
      ["3", "pending", 70, "B"],
      ["4", "failed", 100, "A"], // a duplicate
      ["5", "processing", 30, "B"],
    ] as const
  ).map(([_id, postedStatus, totalAmount, vendorName]) => ({
    _id,
    postedStatus,
    extractedData: { vendorName, totalAmount, currency: "USD", invoiceDate: "2026-01-10" },
  }));
  let seen: Record<string, unknown>[] = [];
  const stub = () => {
    seen = [];
    axios.get = (async (_url: string, config?: { params?: Record<string, unknown> }) => {
      const params = config?.params ?? {};
      seen.push(params);
      const invoices = params.postedStatus ? rows.filter((r) => r.postedStatus === params.postedStatus) : rows;
      return { data: { data: { invoices, pagination: { totalPages: 1 } } } };
    }) as typeof axios.get;
  };

  it("counts posted invoices by default", async () => {
    stub();
    const result = await summarizeSpend("t", "qb", { groupBy: "month" });
    assert.equal(result.status, "posted");
    assert.deepEqual(result.groups.find((g) => g.key === "2026-01")?.totals, [{ currency: "USD", total: 150, count: 2 }]);
  });

  it("passes an explicit status to the backend", async () => {
    stub();
    const result = await summarizeSpend("t", "qb", { groupBy: "month", status: "pending" });
    assert.equal(seen[0].postedStatus, "pending");
    assert.deepEqual(result.groups.find((g) => g.key === "2026-01")?.totals, [{ currency: "USD", total: 70, count: 1 }]);
  });

  it("by vendor leaves out the failed duplicate and unposted scans", async () => {
    stub();
    const result = await summarizeSpend("t", "qb", { groupBy: "vendor" });
    assert.deepEqual(result.groups.find((g) => g.key === "A")?.totals, [{ currency: "USD", total: 100, count: 1 }]);
    assert.deepEqual(result.groups.find((g) => g.key === "B")?.totals, [{ currency: "USD", total: 50, count: 1 }]);
  });

  it("by status counts every status in its own group", async () => {
    stub();
    const result = await summarizeSpend("t", "qb", { groupBy: "status" });
    assert.equal(result.status, "all");
    assert.deepEqual(result.groups.map((g) => g.key).sort(), ["auto", "failed", "manual", "pending", "processing"]);
  });
});
