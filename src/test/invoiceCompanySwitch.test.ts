// M-37: the invoice list belongs to the company selected now. A load for
// another company isn't skipped while the previous one is pending, every page
// carries the company the load started for, and an older reply is dropped.
//
// Run with: npm test   (node --import tsx --test src/test/*.test.ts)
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import { configureStore } from "@reduxjs/toolkit";

import api from "../lib/api";
import { setQbConnectionId } from "../lib/qbConnection";
import invoiceReducer from "../store/invoice/invoiceSlice";
import { getInvoices } from "../store/invoice/invoiceApi";

const originalGet = api.get;

afterEach(() => {
  api.get = originalGet;
  setQbConnectionId(null);
  mock.restoreAll();
});

type Call = { url: string; qb: string | undefined; resolve: (v: unknown) => void };

/** Replaces api.get with a recorder; each call waits until the test resolves it. */
const recordGets = () => {
  const calls: Call[] = [];
  api.get = ((url: string, config?: { headers?: Record<string, string> }) =>
    new Promise<unknown>((resolve) => {
      calls.push({ url, qb: config?.headers?.["X-QB-Id"], resolve });
    })) as typeof api.get;
  return calls;
};

const page = (ids: string[], totalPages = 1) => ({
  data: { data: { invoices: ids.map((_id) => ({ _id, postedStatus: "pending" })), pagination: { totalPages } } },
});

const makeStore = () => configureStore({ reducer: { invoice: invoiceReducer } });
const flush = () => new Promise((r) => setImmediate(r));
const ids = (store: ReturnType<typeof makeStore>) => store.getState().invoice.invoices.map((i) => i._id);

describe("getInvoices across a company switch", () => {
  it("refetches when the company switches mid-load", () => {
    const calls = recordGets();
    const store = makeStore();
    setQbConnectionId("A");
    store.dispatch(getInvoices());
    setQbConnectionId("B");
    store.dispatch(getInvoices());
    assert.equal(calls.length, 2);
    assert.equal(calls[0].qb, "A");
    assert.equal(calls[1].qb, "B");
  });

  it("drops the older company's reply", async () => {
    const calls = recordGets();
    const store = makeStore();
    const now = mock.method(Date, "now", () => 1000);
    setQbConnectionId("A");
    const a = store.dispatch(getInvoices());
    setQbConnectionId("B");
    const b = store.dispatch(getInvoices());
    calls[1].resolve(page(["inv-b"]));
    await b;
    now.mock.mockImplementation(() => 2000);
    calls[0].resolve(page(["inv-a"]));
    await a;
    const inv = store.getState().invoice;
    assert.deepEqual(ids(store), ["inv-b"]);
    assert.equal(inv.invoicesFetchPending, false);
    assert.equal(inv.lastFetchedAt, 1000);
  });

  it("sends later pages for the company the load started for", async () => {
    const calls = recordGets();
    const store = makeStore();
    setQbConnectionId("A");
    const a = store.dispatch(getInvoices());
    setQbConnectionId("B");
    calls[0].resolve(page(["inv-a1"], 2));
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, "/invoices?page=2&limit=100");
    assert.equal(calls[1].qb, "A");
    calls[1].resolve(page(["inv-a2"]));
    await a;
  });

  it("still de-duplicates a second load for the same company", () => {
    const calls = recordGets();
    const store = makeStore();
    setQbConnectionId("A");
    store.dispatch(getInvoices());
    store.dispatch(getInvoices());
    assert.equal(calls.length, 1);
  });

  it("empties the list while another company's load is pending", async () => {
    const calls = recordGets();
    const store = makeStore();
    setQbConnectionId("A");
    const a = store.dispatch(getInvoices());
    calls[0].resolve(page(["inv-a"]));
    await a;
    assert.deepEqual(ids(store), ["inv-a"]);
    setQbConnectionId("B");
    store.dispatch(getInvoices());
    assert.equal(calls.length, 2);
    assert.deepEqual(ids(store), []);
    assert.deepEqual(store.getState().invoice.pendingInvoices, []);
  });

  it("clears the spinner when a dropped reply lands", async () => {
    const calls = recordGets();
    const store = makeStore();
    setQbConnectionId("A");
    const a = store.dispatch(getInvoices());
    assert.equal(store.getState().invoice.loading, true);
    setQbConnectionId("B");
    const b = store.dispatch(getInvoices({ background: true }));
    calls[1].resolve(page(["inv-b"]));
    await b;
    calls[0].resolve(page(["inv-a"]));
    await a;
    assert.equal(store.getState().invoice.loading, false);
    assert.deepEqual(ids(store), ["inv-b"]);
  });
});
