import assert from "node:assert/strict";
import { test } from "node:test";

import { computeLineItemsTax } from "@/lib/quickbooks/taxCode";
import type { Discount, LineItem } from "@/store/invoice/invoiceSlice";
import type { TaxCode } from "@/store/quickBooks/quickBooksSlice";

const gst = { name: "GST", value: "R-GST", rate: 5 };
const pst = { name: "PST BC", value: "R-PST", rate: 7 };
const codes: TaxCode[] = [
  { id: "GST", name: "GST", taxRateIds: [gst], totalRate: 5 },
  { id: "GSTPST", name: "GST/PST BC", taxRateIds: [gst, pst], totalRate: 12 },
  { id: "NORATE", name: "Compound", taxRateIds: [gst], totalRate: null },
];
const byId = new Map(codes.map((c) => [c.id as string, c]));
const line = (amount: number, taxCodeId?: string): LineItem => ({ description: "x", quantity: 1, unitPrice: amount, amount, taxCodeId });

test("pools the base per rate and rounds each pool once", () => {
  // 0.10 × 5% is 0.005 per line: rounded per line that gives 0.03, pooled it gives 0.015, which rounds to 0.02.
  const r = computeLineItemsTax([line(0.1, "GST"), line(0.1, "GST"), line(0.1, "GSTPST")], "", byId);
  const byRate = Object.fromEntries(r.breakdown.map((b) => [b.rateId, b.amount]));
  assert.equal(byRate["R-GST"], 0.02);
  assert.equal(byRate["R-PST"], 0.01);
  assert.equal(r.tax, 0.03);
  assert.equal(r.hasUnknownRate, false);
});

test("a coded discount reduces the base, floored at 0", () => {
  const promo: Discount = { description: "promo", amount: 100, taxCodeId: "GST" };
  assert.equal(computeLineItemsTax([line(1000, "GST")], "", byId, [promo]).tax, 45);
  assert.equal(computeLineItemsTax([line(50, "GST")], "", byId, [promo]).tax, 0);
  // A discount without a code leaves the tax alone.
  assert.equal(computeLineItemsTax([line(1000, "GST")], "", byId, [{ description: "d", amount: 100 }]).tax, 50);
});

test("an unknown or missing rate sets hasUnknownRate and adds no tax", () => {
  assert.equal(computeLineItemsTax([line(100, "NORATE")], "", byId).hasUnknownRate, true);
  const missing = computeLineItemsTax([line(100, "GONE"), line(100, "GST")], "", byId);
  assert.equal(missing.hasUnknownRate, true);
  assert.equal(missing.tax, 5);
});

test("a line without its own code falls back to the invoice-level code", () => {
  const r = computeLineItemsTax([line(100), line(100, "GST")], "GSTPST", byId);
  assert.equal(r.tax, 17); // GST on 200 + PST on 100
  assert.deepEqual(r.usedCodeIds.sort(), ["GST", "GSTPST"]);
  assert.equal(computeLineItemsTax([line(100)], "", byId).tax, 0);
});
