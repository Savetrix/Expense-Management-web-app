// M-34: invoice pages used to be fetched all at once (web list) or in
// back-to-back batches of 4 with no retry (chat). The API allows 20 requests
// per 5 s per IP, so one 429 failed the whole list. Pages now go 4 at a time
// and a 429 is waited out and retried.
//
// Run with: npm test
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { configureStore } from "@reduxjs/toolkit";
import axios, { AxiosError } from "axios";

import api from "../lib/api";
import { listInvoices } from "../lib/chatbot/tools";
import { fetchRemainingPages } from "../lib/fetchAllPages";
import { getInvoices } from "../store/invoice/invoiceApi";
import invoiceReducer from "../store/invoice/invoiceSlice";

const originalApiGet = api.get;
const originalAxiosGet = axios.get;
afterEach(() => {
  api.get = originalApiGet;
  axios.get = originalAxiosGet;
});

const tooMany = () =>
  new AxiosError("Too many requests", "ERR_BAD_REQUEST", undefined, undefined, {
    status: 429,
    statusText: "",
    headers: { "retry-after": "0.01" },
    data: {},
    config: {},
  } as never);

const pageBody = (page: number) => ({
  data: { data: { invoices: [{ _id: `inv-${page}`, postedStatus: "pending" }], pagination: { totalPages: 10 } } },
});

const pageOf = (url: string) => Number(/page=(\d+)/.exec(url)?.[1]);

// api.get stub: 10 pages, one row each, 5 ms per page; counts requests in flight.
// `failPageOnce`: that page answers 429 the first time.
function stubApi(failPageOnce?: number) {
  const stats = { inFlight: 0, maxInFlight: 0, pageFailed: false };
  api.get = (async (url: string) => {
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    try {
      await new Promise((r) => setTimeout(r, 5));
      const page = pageOf(url);
      if (page === failPageOnce && !stats.pageFailed) {
        stats.pageFailed = true;
        throw tooMany();
      }
      return pageBody(page);
    } finally {
      stats.inFlight--;
    }
  }) as typeof api.get;
  return stats;
}

const makeStore = () => configureStore({ reducer: { invoice: invoiceReducer } });

describe("getInvoices fetches pages a few at a time", () => {
  it("never has more than 4 page requests in flight and stores all 10 invoices", async () => {
    const stats = stubApi();
    const store = makeStore();
    const action = await store.dispatch(getInvoices());
    assert.equal(action.type, getInvoices.fulfilled.type);
    assert.ok(stats.maxInFlight <= 4, `max in flight ${stats.maxInFlight}`);
    assert.equal(store.getState().invoice.invoices.length, 10);
  });

  it("waits out a 429 on one page and still loads every invoice", async () => {
    const stats = stubApi(3);
    const store = makeStore();
    const action = await store.dispatch(getInvoices());
    assert.equal(action.type, getInvoices.fulfilled.type);
    assert.ok(stats.pageFailed);
    assert.equal(store.getState().invoice.invoices.length, 10);
  });

  it("waits out a 429 on page 1 and still loads every invoice", async () => {
    const stats = stubApi(1);
    const store = makeStore();
    const action = await store.dispatch(getInvoices());
    assert.equal(action.type, getInvoices.fulfilled.type);
    assert.ok(stats.pageFailed);
    assert.equal(store.getState().invoice.invoices.length, 10);
  });
});

describe("chat listInvoices survives a 429", () => {
  for (const failPage of [3, 1]) {
    it(`retries page ${failPage} after a 429 and counts all 10 invoices`, async () => {
      let failed = false;
      axios.get = (async (_path: string, config?: { params?: { page?: number } }) => {
        const page = config?.params?.page ?? 1;
        if (page === failPage && !failed) {
          failed = true;
          throw tooMany();
        }
        return pageBody(page);
      }) as typeof axios.get;
      const result = await listInvoices("t", "qb", {});
      assert.ok(failed);
      assert.equal(result.totalMatched, 10);
    });
  }

  it("does not retry other errors: a 500 rejects after one call for that page", async () => {
    const calls: number[] = [];
    axios.get = (async (_path: string, config?: { params?: { page?: number } }) => {
      const page = config?.params?.page ?? 1;
      calls.push(page);
      if (page === 3) {
        throw new AxiosError("Server error", "ERR_BAD_RESPONSE", undefined, undefined, {
          status: 500,
          statusText: "",
          headers: {},
          data: {},
          config: {},
        } as never);
      }
      return pageBody(page);
    }) as typeof axios.get;
    await assert.rejects(listInvoices("t", "qb", {}));
    assert.equal(calls.filter((p) => p === 3).length, 1);
  });
});

describe("fetchRemainingPages", () => {
  it("returns [] for a single page and never fetches", async () => {
    let called = false;
    const result = await fetchRemainingPages(1, async () => {
      called = true;
    });
    assert.deepEqual(result, []);
    assert.equal(called, false);
  });
});
