// O2 / O5 (deep eval): the invoice detail page fetched before the company was
// picked (no X-QB-Id → 400) and bounced to the list on any failure, including
// a rate-limit 429. Now it waits for the company, retries a 429 once, and only
// a real 404 sends the user back to the list.
//
// Run with: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { configureStore } from "@reduxjs/toolkit";
import { AxiosError } from "axios";

import api from "../lib/api";
import { getInvoiceDetails } from "../store/invoice/invoiceApi";
import invoiceReducer from "../store/invoice/invoiceSlice";

const originalGet = api.get;
afterEach(() => {
  api.get = originalGet;
});

const httpError = (status: number) =>
  new AxiosError(`HTTP ${status}`, "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    statusText: "",
    headers: { "retry-after": "0.01" },
    data: { message: status === 404 ? "Invoice not found" : "Too many requests" },
    config: {},
  } as never);

const ok = { data: { data: { invoice: { _id: "inv-1", postedStatus: "auto" } } } };

/** api.get answers each call with the next item: a status code throws, anything else resolves. */
const stubGets = (...replies: Array<number | object>) => {
  const urls: string[] = [];
  api.get = (async (url: string) => {
    urls.push(url);
    const reply = replies.shift();
    if (typeof reply === "number") throw httpError(reply);
    return reply;
  }) as typeof api.get;
  return urls;
};

const makeStore = () => configureStore({ reducer: { invoice: invoiceReducer } });

describe("getInvoiceDetails on a rate limit or a missing invoice", () => {
  it("a 429 then a 200 shows the invoice", async () => {
    const urls = stubGets(429, ok);
    const store = makeStore();
    await store.dispatch(getInvoiceDetails("inv-1"));
    const s = store.getState().invoice;
    assert.equal(urls.length, 2);
    assert.equal(s.selectedInvoice?._id, "inv-1");
    assert.equal(s.invoiceDetailsErrorFor, null);
  });

  it("a 429 that persists fails without the not-found status", async () => {
    const urls = stubGets(429, 429, ok);
    const store = makeStore();
    await store.dispatch(getInvoiceDetails("inv-1"));
    const s = store.getState().invoice;
    assert.equal(urls.length, 2, "retried once only");
    assert.equal(s.invoiceDetailsErrorFor, "inv-1");
    assert.equal(s.invoiceDetailsErrorStatus, 429);
  });

  it("a 404 is recorded as not found, without a retry", async () => {
    const urls = stubGets(404, ok);
    const store = makeStore();
    await store.dispatch(getInvoiceDetails("inv-1"));
    const s = store.getState().invoice;
    assert.equal(urls.length, 1);
    assert.equal(s.invoiceDetailsErrorFor, "inv-1");
    assert.equal(s.invoiceDetailsErrorStatus, 404);
  });

  it("a new fetch clears the previous failure's status", async () => {
    stubGets(404, ok);
    const store = makeStore();
    await store.dispatch(getInvoiceDetails("inv-1"));
    await store.dispatch(getInvoiceDetails("inv-1"));
    assert.equal(store.getState().invoice.invoiceDetailsErrorStatus, null);
  });
});

// No DOM in this test runner, so the page's effects are checked in its source.
describe("InvoiceDetailContentV2", () => {
  const src = readFileSync(join(process.cwd(), "src/components/v2/invoices/InvoiceDetailContentV2.tsx"), "utf8");

  it("fetches the invoice and tax codes only once the company is set, and again when it changes", () => {
    assert.match(src, /if \(qbConnectionId\) dispatch\(getInvoiceDetails\(invoiceId\)\);[\s\S]{0,120}\}, \[invoiceId, qbConnectionId\]\);/);
    assert.match(src, /if \(accessToken && qbConnectionId && [^\n]*fetchQuickBooksTaxCodes[\s\S]{0,120}\}, \[accessToken, qbConnectionId\]\);/);
    assert.equal((src.match(/dispatch\(fetchQuickBooksTaxCodes/g) ?? []).length, 1);
  });

  it("goes back to the list only on a 404", () => {
    assert.match(src, /const notFound = useAppSelector\(\(state\) => detailsFailed && state\.invoice\.invoiceDetailsErrorStatus === 404\);/);
    assert.match(src, /if \(!notFound \|\| invoiceObject\) return;[\s\S]{0,200}router\.replace\("\/invoices"\);/);
    assert.equal((src.match(/router\.replace\("\/invoices"\)/g) ?? []).length, 1);
    assert.match(src, /detailsFailed && !notFound \?[\s\S]{0,400}Try again/);
  });
});

describe("InvoiceReviewContentV2", () => {
  const src = readFileSync(join(process.cwd(), "src/components/v2/invoices/InvoiceReviewContentV2.tsx"), "utf8");

  it("fetches nothing until the company is set, and again when it changes", () => {
    assert.match(src, /if \(!qbConnectionId\) return;\s+dispatch\(getInvoiceDetails\(invoiceId\)\);[\s\S]{0,900}\}, \[invoiceId, qbConnectionId\]\);/);
    assert.match(src, /if \(!accessToken \|\| !qbConnectionId\) return;[\s\S]{0,1200}\}, \[accessToken, qbConnectionId\]\);/);
    assert.match(src, /useFixedAssetTags\(!isClaimReceipt && !!qbConnectionId\)/);
  });

  it("goes back to the list only on a 404", () => {
    assert.match(src, /if \(!notFound \|\| invoiceObject\) return;[\s\S]{0,200}router\.replace\("\/invoices"\);/);
    assert.match(src, /detailsFailed && !notFound \?[\s\S]{0,400}Try again/);
  });
});
