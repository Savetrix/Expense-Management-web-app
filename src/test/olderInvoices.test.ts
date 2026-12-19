// Invoices list: older settled invoices fold under "View older invoices".
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isOlderInvoice, splitOlder } from "../components/v2/invoices/olderInvoices";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const daysAgo = (d: number) => NOW - d * 86_400_000;

describe("older invoices fold away (Saurabh, 19 Dec)", () => {
  it("posted, failed or rejected and over 30 days old: folded", () => {
    for (const postedStatus of ["auto", "manual", "failed"]) assert.equal(isOlderInvoice({ postedStatus }, daysAgo(31), NOW), true, postedStatus);
  });

  it("30 days or newer: shown", () => {
    assert.equal(isOlderInvoice({ postedStatus: "auto" }, daysAgo(30), NOW), false);
    assert.equal(isOlderInvoice({ postedStatus: "failed" }, daysAgo(2), NOW), false);
  });

  it("pending and processing always show, however old", () => {
    assert.equal(isOlderInvoice({ postedStatus: "pending" }, daysAgo(400), NOW), false);
    assert.equal(isOlderInvoice({ postedStatus: "processing" }, daysAgo(400), NOW), false);
  });

  it("an invoice with no date is never folded", () => {
    assert.equal(isOlderInvoice({ postedStatus: "auto" }, 0, NOW), false);
  });

  it("split keeps the order of both halves", () => {
    const rows = [
      { id: "a", postedStatus: "auto", at: daysAgo(1) },
      { id: "b", postedStatus: "auto", at: daysAgo(90) },
      { id: "c", postedStatus: "pending", at: daysAgo(90) },
      { id: "d", postedStatus: "failed", at: daysAgo(45) },
    ];
    const { recent, older } = splitOlder(rows, (r) => r.at, NOW);
    assert.deepEqual(recent.map((r) => r.id), ["a", "c"]);
    assert.deepEqual(older.map((r) => r.id), ["b", "d"]);
  });
});
