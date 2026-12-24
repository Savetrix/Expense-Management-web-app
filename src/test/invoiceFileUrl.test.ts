import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { isInvoiceFileUrl, DEFAULT_INVOICE_FILE_HOSTS } from "../lib/invoiceFileUrl";

const PROD = ["scantrix-uploads.s3.ap-south-1.amazonaws.com"];
const OURS = "https://scantrix-uploads.s3.ap-south-1.amazonaws.com/invoices/a.pdf?X-Amz-Signature=x";

describe("isInvoiceFileUrl (L-35)", () => {
  it("accepts a signed URL on our bucket", () => {
    assert.equal(isInvoiceFileUrl(OURS, PROD), true);
  });
  it("refuses another host", () => {
    assert.equal(isInvoiceFileUrl("https://evil.example/x.pdf", PROD), false);
  });
  it("refuses http", () => {
    assert.equal(isInvoiceFileUrl("http://scantrix-uploads.s3.ap-south-1.amazonaws.com/a.pdf", PROD), false);
  });
  it("refuses a host that only starts with ours", () => {
    assert.equal(isInvoiceFileUrl("https://scantrix-uploads.s3.ap-south-1.amazonaws.com.evil.com/a.pdf", PROD), false);
  });
  it("refuses someone else's bucket", () => {
    assert.equal(isInvoiceFileUrl("https://attacker.s3.ap-south-1.amazonaws.com/a.pdf", PROD), false);
  });
  it("refuses javascript: and non-URLs", () => {
    assert.equal(isInvoiceFileUrl("javascript:alert(1)", PROD), false);
    assert.equal(isInvoiceFileUrl("not a url", PROD), false);
  });
  it("accepts a custom host list", () => {
    assert.equal(
      isInvoiceFileUrl("https://dev-bucket.s3.us-east-1.amazonaws.com/a.png", ["dev-bucket.s3.us-east-1.amazonaws.com"]),
      true,
    );
  });
  it("default list allows our bucket only", () => {
    assert.equal(isInvoiceFileUrl(OURS, DEFAULT_INVOICE_FILE_HOSTS), true);
    assert.equal(isInvoiceFileUrl("https://evil.example/x.pdf", DEFAULT_INVOICE_FILE_HOSTS), false);
  });
});
