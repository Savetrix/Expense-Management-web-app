import assert from "node:assert/strict";
import { test } from "node:test";

import { withoutAiFill } from "@/components/v2/invoices/aiFill";

const payload = {
  currency: "CAD",
  glAccountId: "AI" as string | null,
  taxCodeId: "HST" as string | null,
  lineItems: [
    { description: "a", quantity: 1, unitPrice: 10, amount: 10, glAccountId: "AI", taxCodeId: "HST" },
    { description: "b", quantity: 1, unitPrice: 5, amount: 5, glAccountId: "OWN", taxCodeId: "GST" },
  ],
  extraCharges: [{ description: "ship", amount: 3, glAccountId: "AI" }],
  discounts: [{ description: "promo", amount: 2, glAccountId: "OWN" }],
};

test("pending Save strips only untouched AI values", () => {
  const out = withoutAiFill(payload, { gl: { id: "AI", reason: "r" }, tax: { id: "HST", reason: "r" } });
  assert.equal(out.glAccountId, null);
  assert.equal(out.taxCodeId, null);
  assert.equal(out.lineItems[0].glAccountId, undefined);
  assert.equal(out.lineItems[0].taxCodeId, null);
  assert.equal(out.lineItems[1].glAccountId, "OWN");
  assert.equal(out.lineItems[1].taxCodeId, "GST");
  assert.equal(out.extraCharges[0].glAccountId, null);
  assert.equal(out.discounts[0].glAccountId, "OWN");
  assert.equal(out.currency, "CAD");
});

test("a picked (non-AI) value is saved as is", () => {
  assert.equal(withoutAiFill(payload, null), payload);
  const glOnly = withoutAiFill(payload, { gl: { id: "AI", reason: "r" } });
  assert.equal(glOnly.taxCodeId, "HST");
  assert.equal(glOnly.lineItems[0].taxCodeId, "HST");
});
