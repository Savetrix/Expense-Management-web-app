// list_invoices' status filter: the backend reads `postedStatus` and ignores
// `status`, so sending `status` returned every invoice (H-11).
//
// Run with: npm test
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import axios from "axios";

import { listInvoices } from "../lib/chatbot/tools";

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
