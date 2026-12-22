// Invoice list export and email (#6): src/lib/invoiceExport.ts + the send cap.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { invoiceExportRows, invoiceListEmail, toCsv } from "@/lib/invoiceExport";
import { __resetAbuseStateForTests, isRateLimited } from "@/lib/customPlanEnquiry/abuse";

describe("toCsv", () => {
  it("quotes commas, quotes and newlines", () => {
    assert.equal(toCsv([["a,b", 'say "hi"', "line1\nline2"]]), '"a,b","say ""hi""","line1\nline2"');
  });

  it("guards cells that would run as formulas, but keeps negative numbers", () => {
    assert.equal(toCsv([["=SUM(A1)", "+1+2", "@cmd", "-x", "-12.50", "ok"]]), `"'=SUM(A1)","'+1+2","'@cmd","'-x","-12.50","ok"`);
  });
});

describe("invoiceExportRows", () => {
  it("labels a rejected invoice Rejected and fills the columns", () => {
    const rejected: InvoiceRecord = {
      _id: "1",
      postedStatus: "failed",
      rejectedAt: "2026-12-01T00:00:00Z",
      extractedData: { vendorName: "Acme", invoiceNumber: "INV-1", totalAmount: 12.5, currency: "CAD" },
      statusHistory: [{ postedStatus: "failed", changedAt: "2026-12-01T00:00:00Z", reason: "Rejected by user" }],
    };
    const pending: InvoiceRecord = { _id: "2", postedStatus: "pending", extractedData: { vendorName: "Beta" } };
    const [header, first, second] = invoiceExportRows([rejected, pending]);
    assert.equal(header.length, 10);
    assert.equal(first[0], "Acme");
    assert.equal(first[4], "Rejected");
    assert.equal(first[5], "12.50");
    assert.equal(second[4], "Pending");
    assert.equal(second[9], "");
  });
});

describe("invoiceListEmail", () => {
  it("escapes the vendor name and the note", () => {
    const rows = invoiceExportRows([{ _id: "1", postedStatus: "pending", extractedData: { vendorName: "<b>Evil</b> & Co" } }]);
    const mail = invoiceListEmail({ companyName: "Co", senderName: "Sam", note: "<script>x</script>", rows, total: 1 });
    assert.ok(mail.html.includes("&lt;b&gt;Evil&lt;/b&gt; &amp; Co"));
    assert.ok(mail.html.includes("&lt;script&gt;x&lt;/script&gt;"));
    assert.ok(!mail.html.includes("<script>"));
    assert.ok(mail.text.includes("Note: <script>x</script>"));
  });

  it("says when only the first rows are shown", () => {
    const rows = invoiceExportRows([{ _id: "1" }, { _id: "2" }]);
    const capped = invoiceListEmail({ companyName: "Co", senderName: "Sam", note: "", rows, total: 700 });
    assert.ok(capped.html.includes("Showing the first 2 of 700."));
    assert.ok(capped.text.includes("Showing the first 2 of 700."));
    const full = invoiceListEmail({ companyName: "Co", senderName: "Sam", note: "", rows, total: 2 });
    assert.ok(!full.text.includes("Showing the first"));
  });
});

describe("invoice-list send cap", () => {
  beforeEach(() => __resetAbuseStateForTests());

  it("allows 20 a day per user", () => {
    const t = Date.now();
    for (let i = 0; i < 20; i += 1) assert.equal(isRateLimited("invoice-list:u1", t, 20, 86_400_000), false, `send ${i + 1}`);
    assert.equal(isRateLimited("invoice-list:u1", t, 20, 86_400_000), true);
    assert.equal(isRateLimited("invoice-list:u2", t, 20, 86_400_000), false);
    assert.equal(isRateLimited("invoice-list:u1", t + 86_400_000, 20, 86_400_000), false);
  });
});
