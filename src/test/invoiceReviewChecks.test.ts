import assert from "node:assert/strict";
import { test } from "node:test";

import {
  billToMismatch,
  effectiveTaxCode,
  explainTotalMismatch,
  isTaxMismatchReason,
  lastInvoiceTaxCode,
  buildPatternIndex,
  numberPattern,
  patternConflict,
  patternConflictText,
  rankSuggestedVendors,
  type TotalMismatchInput,
} from "@/lib/invoiceReviewChecks";
import type { InvoiceRecord } from "@/store/invoice/invoiceSlice";
import { taxCodeForRate } from "@/lib/quickbooks/taxCode";
import type { TaxCode } from "@/store/quickBooks/quickBooksSlice";

const base: TotalMismatchInput = {
  gap: 0,
  linesSum: 0,
  computedTax: 0,
  scannedTax: 0,
  scannedSubtotal: 0,
  chargesSum: 0,
  scannedChargesSum: 0,
  discountsSum: 0,
  scannedDiscountsSum: 0,
  codeLabel: "",
  currency: "CAD",
};

test("tracker example: 29.00 under Exempt, scan says 3.77 tax and 32.77 → tax at 13%", () => {
  const r = explainTotalMismatch({ ...base, gap: 3.77, linesSum: 29, scannedTax: 3.77, scannedSubtotal: 29, codeLabel: "Exempt" });
  assert.equal(r.cause, "tax");
  assert.ok(Math.abs((r.rate ?? 0) - 13) < 0.01);
  assert.equal(r.text, "the invoice charges CAD 3.77 tax (13%) but Exempt adds none.");
});

test("a wrong rate names the code and both tax amounts", () => {
  const r = explainTotalMismatch({ ...base, gap: 2.32, linesSum: 29, computedTax: 1.45, scannedTax: 3.77, scannedSubtotal: 29, codeLabel: "GST" });
  assert.equal(r.cause, "tax");
  assert.equal(r.text, "GST gives CAD 1.45, the invoice shows CAD 3.77 (13%).");
});

test("taxCodeForRate: a hint picks HST ON over GST; two unhinted 13% codes → null", () => {
  const codes: TaxCode[] = [
    { id: "1", name: "GST", totalRate: 13 },
    { id: "2", name: "HST ON", totalRate: 13 },
    { id: "3", name: "Exempt", totalRate: 0 },
    { id: "4", name: "Old HST", totalRate: 13, isDeleted: true },
    { id: "5", name: "Unsynced HST", totalRate: null },
  ];
  assert.equal(taxCodeForRate(codes, 13.0, ["HST 13%"])?.id, "2");
  assert.equal(taxCodeForRate(codes, 13.0, []), null);
  // "on" is shared only with "HST ON" but is a generic word, so it must not decide.
  assert.equal(taxCodeForRate(codes, 13.0, ["Tax on purchases 13"]), null);
  assert.equal(taxCodeForRate(codes, 12.9, ["anything"]), null);
  assert.equal(taxCodeForRate(codes, 0, [])?.id, "3");
});

test("a missing line → lines (with and without tax on it)", () => {
  assert.equal(explainTotalMismatch({ ...base, gap: 50, linesSum: 100, scannedSubtotal: 150 }).cause, "lines");
  // 100 at 13% = 113; scan 150 + 19.50 = 169.50; the missing 50 carries 6.50 tax.
  const taxed = explainTotalMismatch({ ...base, gap: 56.5, linesSum: 100, computedTax: 13, scannedTax: 19.5, scannedSubtotal: 150, codeLabel: "HST ON" });
  assert.equal(taxed.cause, "lines");
});

test("dropped charges → charges; dropped discount → discounts", () => {
  const charges = explainTotalMismatch({ ...base, gap: 5, linesSum: 100, scannedSubtotal: 100, scannedChargesSum: 5 });
  assert.equal(charges.cause, "charges");
  assert.equal(charges.text, "extra charges of CAD 5.00 on the scan aren't included.");
  const discounts = explainTotalMismatch({ ...base, gap: -10, linesSum: 100, scannedSubtotal: 100, scannedDiscountsSum: 10 });
  assert.equal(discounts.cause, "discounts");
});

test("tax after a discount: the rate is on the subtotal less the discount (13%, not 11.6%)", () => {
  const r = explainTotalMismatch({ ...base, gap: 20.8, linesSum: 180, scannedTax: 20.8, scannedSubtotal: 180, discountsSum: 20, scannedDiscountsSum: 20 });
  assert.equal(r.cause, "tax");
  assert.ok(Math.abs((r.rate ?? 0) - 13) < 0.01);
  assert.ok(Math.abs((r.altRate ?? 0) - 11.56) < 0.01);
  assert.equal(r.text, "the invoice charges CAD 20.80 tax (13%) but no tax code is set.");
});

test("an uncoded discount that doesn't lower the tax → discountTax, not the invoice's code", () => {
  // 100 at 13% less an untaxed 10: codes give 13.00, the invoice 11.70 (13% of 90).
  const r = explainTotalMismatch({ ...base, gap: -1.3, linesSum: 100, computedTax: 13, scannedTax: 11.7, scannedSubtotal: 100, discountsSum: 10, scannedDiscountsSum: 10, uncodedDiscountsSum: 10, codeLabel: "HST ON" });
  assert.equal(r.cause, "discountTax");
});

test("a removed taxed discount is found with its tax (20 + 2.60)", () => {
  const r = explainTotalMismatch({ ...base, gap: -22.6, linesSum: 180, computedTax: 23.4, scannedTax: 20.8, scannedSubtotal: 180, scannedDiscountsSum: 20, codeLabel: "HST ON" });
  assert.equal(r.cause, "discounts");
});

test("rankSuggestedVendors ignores words every company has (Technology, Inc)", () => {
  const list = [{ displayName: "HeyGen Technology Inc." }, { displayName: "E2E-A Heronsoft" }];
  assert.equal(rankSuggestedVendors("Heronsoft Technology Inc.", list)[0].displayName, "E2E-A Heronsoft");
});

test("anything else → other", () => {
  const r = explainTotalMismatch({ ...base, gap: -7.5, linesSum: 100, scannedSubtotal: 100 });
  assert.equal(r.cause, "other");
  assert.equal(r.text, "difference of CAD 7.50; check line items, tax and charges.");
});

test("isTaxMismatchReason matches the raw API reason, not vendor reasons", () => {
  assert.equal(
    isTaxMismatchReason("Pending — Tax doesn't match: the vendor's tax code gives 29.00, the invoice says 32.77. Please review before posting."),
    true,
  );
  assert.equal(
    isTaxMismatchReason("Pending — Tax doesn't match: the vendor has no tax code, so the bill comes to 29.00, the invoice says 32.77. Please review before posting."),
    true,
  );
  assert.equal(isTaxMismatchReason("Pending — similar vendor(s) found"), false);
});

const line = (taxCodeId: string | null) => ({ description: "x", quantity: 1, unitPrice: 10, amount: 10, taxCodeId });

test("effectiveTaxCode: uniform lines, mixed lines, no lines", () => {
  assert.equal(effectiveTaxCode({ taxCodeId: null, lineItems: [line("HST"), line("HST")] }), "HST");
  // A line with no code inherits the invoice-level one.
  assert.equal(effectiveTaxCode({ taxCodeId: "HST", lineItems: [line(null), line("HST")] }), "HST");
  assert.equal(effectiveTaxCode({ taxCodeId: "EX", lineItems: [line("HST"), line("GST")] }), "EX");
  assert.equal(effectiveTaxCode({ taxCodeId: "EX", lineItems: [] }), "EX");
  // A zero-amount line is dropped from the bill, so it doesn't make the lines mixed.
  assert.equal(effectiveTaxCode({ taxCodeId: "EX", lineItems: [line("HST"), { ...line("GST"), amount: 0 }] }), "HST");
  assert.equal(effectiveTaxCode({ taxCodeId: null }), null);
});

const inv = (id: string, fields: Partial<InvoiceRecord> & { tax?: string; postedAt?: string; vendorDbId?: string; name?: string }): InvoiceRecord => ({
  _id: id,
  postedStatus: fields.postedStatus ?? "manual",
  vendor: { vendorDbId: fields.vendorDbId },
  quickbooks: { postedAt: fields.postedAt },
  extractedData: { vendorName: fields.name ?? "Acme", invoiceNumber: `N-${id}`, taxCodeId: fields.tax ?? null, lineItems: [] },
});
const who = { vendorId: "V1", vendorName: "Acme", excludeId: "me" };

test("lastInvoiceTaxCode: the newest postedAt wins; this invoice is left out", () => {
  const list = [
    inv("a", { vendorDbId: "V1", tax: "EX", postedAt: "2026-11-01T00:00:00Z" }),
    inv("b", { vendorDbId: "V1", tax: "HST", postedAt: "2026-12-01T00:00:00Z", postedStatus: "auto" }),
    inv("me", { vendorDbId: "V1", tax: "GST", postedAt: "2026-12-20T00:00:00Z" }),
  ];
  assert.deepEqual(lastInvoiceTaxCode(list, who), { taxCodeId: "HST", number: "N-b", postedAt: "2026-12-01T00:00:00Z" });
});

test("lastInvoiceTaxCode: pending and failed rows are ignored", () => {
  const list = [
    inv("a", { vendorDbId: "V1", tax: "EX", postedAt: "2026-11-01T00:00:00Z" }),
    inv("p", { vendorDbId: "V1", tax: "HST", postedStatus: "pending", postedAt: "2026-12-10T00:00:00Z" }),
    inv("f", { vendorDbId: "V1", tax: "GST", postedStatus: "failed", postedAt: "2026-12-11T00:00:00Z" }),
  ];
  assert.equal(lastInvoiceTaxCode(list, who)?.taxCodeId, "EX");
  assert.equal(lastInvoiceTaxCode([list[1], list[2]], who), null);
});

test("lastInvoiceTaxCode: vendorDbId match, else name match", () => {
  const list = [
    // Another vendor with the same name: the id decides.
    inv("other", { vendorDbId: "V2", tax: "GST", postedAt: "2026-12-15T00:00:00Z" }),
    inv("byName", { name: "ACME", tax: "HST", postedAt: "2026-12-01T00:00:00Z" }),
    inv("noMatch", { name: "Globex", tax: "EX", postedAt: "2026-12-18T00:00:00Z" }),
  ];
  assert.equal(lastInvoiceTaxCode(list, who)?.taxCodeId, "HST");
});

test("rankSuggestedVendors: the share of the vendor's words in the scanned name, ties to the shorter name", () => {
  const v = (displayName: string) => ({ displayName });
  const names = (scanned: string, list: string[]) => rankSuggestedVendors(scanned, list.map(v)).map((x) => x.displayName);
  assert.deepEqual(names("Heygen Technology Inc.", ["Heygen Studio", "HeyGen", "Acme"]), ["HeyGen", "Heygen Studio", "Acme"]);
  assert.deepEqual(names("Acme Corp", ["Acme Holdings", "Acme Co"]), ["Acme Co", "Acme Holdings"]);
  assert.deepEqual(names("", ["B", "A"]), ["B", "A"]);
});

const posted = (id: string, number: string, name: string, vendorDbId?: string, postedStatus = "auto"): InvoiceRecord => ({
  _id: id,
  postedStatus,
  vendor: { vendorDbId },
  extractedData: { vendorName: name, invoiceNumber: number },
});

test("numberPattern: a 6+ alphanumeric prefix with a letter and a digit; 'INV-0001' is never a pattern", () => {
  assert.equal(numberPattern("6ckfoibj-0002"), "6CKFOIBJ-");
  assert.equal(numberPattern("#6CKFOIBJ-0002"), "6CKFOIBJ-");
  assert.equal(numberPattern("INV-0001"), null);
  assert.equal(numberPattern("INVOICE-0001"), null);
  assert.equal(numberPattern("123456-0001"), null);
  assert.equal(numberPattern(""), null);
});

test("tracker example: HeyGen's -0002 follows Celonis's numbering", () => {
  const index = buildPatternIndex([
    posted("c1", "6CKFOIBJ-0001", "Celonis", "VC"),
    posted("c2", "6CKFOIBJ-0003", "Celonis", "VC", "manual"),
    posted("a1", "6CKFOIBJ-0001", "Apple", "VA"),
    posted("h1", "6CKFOIBJ-0002", "HeyGen", "VH"),
  ]);
  const flagged = patternConflict(index, { number: "6CKFOIBJ-0002", vendorId: "VH", vendorName: "HeyGen", excludeId: "h1" });
  assert.deepEqual(flagged, { vendorId: "VC", vendorName: "Celonis", numbers: ["6CKFOIBJ-0001", "6CKFOIBJ-0003"] });
  assert.equal(
    patternConflictText("6CKFOIBJ-0002", flagged!.numbers, "Celonis"),
    "#6CKFOIBJ-0002 looks like Celonis's numbering (#6CKFOIBJ-0001, #6CKFOIBJ-0003). Check the vendor.",
  );
  // Celonis's own rows are not flagged.
  assert.equal(patternConflict(index, { number: "6CKFOIBJ-0003", vendorId: "VC", vendorName: "Celonis", excludeId: "c2" }), null);
});

test("a pattern used by more than 3 vendors is ignored", () => {
  const index = buildPatternIndex(["A", "B", "C", "D"].map((v, i) => posted(`x${i}`, `INV2024A-000${i}`, v, `V${v}`)));
  assert.equal(patternConflict(index, { number: "INV2024A-0009", vendorName: "E", excludeId: "new" }), null);
});

test("the same vendorDbId under two spellings is not flagged", () => {
  const index = buildPatternIndex([
    posted("c1", "6CKFOIBJ-0001", "Celonis", "VC"),
    posted("c2", "6CKFOIBJ-0002", "Celonis SE", "VC"),
    posted("o1", "6CKFOIBJ-0003", "Other", "VO"),
  ]);
  assert.equal(patternConflict(index, { number: "6CKFOIBJ-0004", vendorId: "VC", vendorName: "Celonis Inc", excludeId: "new" }), null);
});

test("pending rows are not evidence", () => {
  const index = buildPatternIndex([
    posted("c1", "6CKFOIBJ-0001", "Celonis", "VC", "pending"),
    posted("c2", "6CKFOIBJ-0002", "Celonis", "VC", "failed"),
  ]);
  assert.equal(patternConflict(index, { number: "6CKFOIBJ-0003", vendorName: "HeyGen", excludeId: "new" }), null);
});

test("billToMismatch ignores legal words and punctuation, flags another company", () => {
  assert.equal(billToMismatch("Acme Holdings Inc.", "Acme Holdings"), false);
  assert.equal(billToMismatch("ACME LTD", "Acme Limited"), false);
  assert.equal(billToMismatch("Globex Corp", "Acme Ltd"), true);
  assert.equal(billToMismatch("A & B Co", "A and B Company"), false);
  assert.equal(billToMismatch("", "Acme Ltd"), false);
  assert.equal(billToMismatch(null, "Acme Ltd"), false);
});
