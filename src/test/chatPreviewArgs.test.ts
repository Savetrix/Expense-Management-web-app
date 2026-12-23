// CL-3 / M-33: the Confirm preview names what a post really does, and every ticket carries its own preview.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import axios from "axios";

import { __resetBankDoorForTests } from "../lib/bankFeeds/door";
import { mintConsentTicket } from "../lib/chatbot/consent";
import { describeChange, type PreviewLookups } from "../lib/chatbot/preview";
import { callTool } from "../lib/chatbot/tools";

const lookups: PreviewLookups = {
  invoice: async () => ({ vendor: "Acme Ltd", totalAmount: 100, currency: "USD" }),
  vendorName: async (id) => (id === "v2" ? "Acme Holdings" : null),
  taxName: async () => null,
  glName: async () => null,
};

describe("the preview says what a post and an update really do", () => {
  const original = { get: axios.get, post: axios.post, patch: axios.patch, delete: axios.delete, fetch: globalThis.fetch, bankUri: process.env.BANK_MONGODB_URI };
  const writes: string[] = [];

  beforeEach(() => {
    // Never open the real bank Mongo or reach a real backend: the door answers 401.
    delete process.env.BANK_MONGODB_URI;
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    __resetBankDoorForTests();
    writes.length = 0;
    axios.get = (async (url: string) => {
      if (url.endsWith("/invoices/i1")) return { data: { data: { invoice: { _id: "i1", postedStatus: "pending", extractedData: { vendorName: "Acme Ltd", totalAmount: 100, currency: "USD" } } } } };
      throw new Error(`unexpected GET ${url}`);
    }) as typeof axios.get;
    const record = (verb: string) => (async (url: string) => {
      writes.push(`${verb} ${url}`);
      return { data: {} };
    }) as never;
    axios.post = record("POST");
    axios.patch = record("PATCH");
    axios.delete = record("DELETE");
  });

  afterEach(() => {
    axios.get = original.get;
    axios.post = original.post;
    axios.patch = original.patch;
    axios.delete = original.delete;
    globalThis.fetch = original.fetch;
    if (original.bankUri === undefined) delete process.env.BANK_MONGODB_URI;
    else process.env.BANK_MONGODB_URI = original.bankUri;
  });

  it("(a) a post names the vendor the bill goes to and the fields it changes", async () => {
    const text = await describeChange("post_invoice_to_qb", { invoiceId: "i1", vendorId: "v2", extractedData: { totalAmount: 900 }, confirm: true }, "t", "qb", lookups);
    assert.match(text, /the vendor "Acme Holdings"/);
    assert.match(text, /total amount: 900/);
  });

  it("(b) an update that sends lines says they replace the invoice's lines", async () => {
    const text = await describeChange("update_invoice", { invoiceId: "i1", extractedData: { lineItems: [{ amount: 1 }, { amount: 2 }] } }, "t", "qb", lookups);
    assert.match(text, /2 line items \(replacing the invoice's lines\)/);
  });

  it("(c) a ticket re-minted after a refused yes carries its own preview", async () => {
    const pendingTickets: string[] = [];
    const pendingPreviews: string[] = [];
    const pendingCalls: { name: string; args: Record<string, unknown> }[] = [];
    const result = (await callTool("reject_invoice", { invoiceId: "i1", reason: "dup" }, "t", "qb", {
      userConfirmed: true,
      confirmedTicket: mintConsentTicket("reject_invoice", { invoiceId: "i0" }, "t", "r1"),
      requestId: "r2",
      pendingTickets,
      pendingPreviews,
      pendingCalls,
    })) as { confirmationRequired?: boolean };
    assert.equal(result.confirmationRequired, true);
    assert.equal(pendingTickets.length, 1);
    assert.equal(pendingPreviews.length, 1);
    assert.match(pendingPreviews[0], /^Reject the invoice from Acme Ltd/);
    assert.deepEqual(writes, []);
  });

  it("(d) the reject preview is unchanged", async () => {
    const text = await describeChange("reject_invoice", { invoiceId: "i1", reason: "dup" }, "t", "qb", lookups);
    assert.equal(text, "Reject the invoice from Acme Ltd (100.00 USD). Reason: dup. It won't be posted.");
  });
});
