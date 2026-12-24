// M-40: day-only invoice and due dates ("2026-11-01") must show the same day
// for users west of UTC; real timestamps still show in local time.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { formatInvoiceDate } from "../lib/invoiceDisplay";
import { formatDetailDate } from "../lib/invoiceDetailTheme";

// Each node --test file runs in its own process, so this only affects this file.
process.env.TZ = "America/Toronto";

describe("date-only invoice dates (M-40)", () => {
  it("runs west of UTC", () => {
    assert.equal(new Date("2026-11-01").getDate(), 31);
  });

  it("formatInvoiceDate shows the stored day", () => {
    assert.equal(formatInvoiceDate("2026-11-01"), "Nov 1, 2026");
  });

  it("formatDetailDate shows the stored day", () => {
    assert.equal(formatDetailDate("2026-11-01"), "November 1, 2026");
  });

  it("a real timestamp still shows the local day", () => {
    assert.equal(formatInvoiceDate("2026-11-01T03:00:00.000Z"), "Oct 31, 2026");
  });

  it("keeps the empty and unparseable cases", () => {
    assert.equal(formatInvoiceDate("not a date"), "not a date");
    assert.equal(formatInvoiceDate(null), "—");
    assert.equal(formatDetailDate(undefined), "—");
  });
});
