// O3 / O6 (deep eval): a 429 on /qb-connections marked the company list as
// loaded and empty, so the app said "No company connected" until a reload; the
// bank page also asked for invoices before the company was set (400). Now a
// 429 is waited out, a failed first load stays "not loaded" so AppShell tries
// again, and the bank page waits for the company.
//
// Run with: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { configureStore } from "@reduxjs/toolkit";
import { AxiosError } from "axios";

import api from "../lib/api";
import { getMyQBConnections } from "../store/quickBooks/quickBooksApi";
import quickBooksReducer from "../store/quickBooks/quickBooksSlice";

const originalGet = api.get;
afterEach(() => {
  api.get = originalGet;
});

const httpError = (status: number) =>
  new AxiosError(`HTTP ${status}`, "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    statusText: "",
    headers: { "retry-after": "0.01" },
    data: { message: status === 429 ? "Too many requests" : "Not found" },
    config: {},
  } as never);

const ok = { data: { data: { connections: [{ _id: "qb-1", realmId: "r-1", name: "Acme", status: "connected" }] } } };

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

const makeStore = () => configureStore({ reducer: { quickBooks: quickBooksReducer } });

describe("getMyQBConnections on a rate limit", () => {
  it("a 429 then a 200 ends with the company selected", async () => {
    const urls = stubGets(429, ok);
    const store = makeStore();
    await store.dispatch(getMyQBConnections({ accessToken: "t" }));
    const s = store.getState().quickBooks;
    assert.equal(urls.length, 2);
    assert.equal(s.connectionsLoaded, true);
    assert.equal(s.qbConnectionId, "qb-1");
    assert.equal(s.connected, true);
  });

  it("a 429 that persists leaves the list not loaded, so it is not shown as no company", async () => {
    stubGets(429, 429, 429);
    const store = makeStore();
    await store.dispatch(getMyQBConnections({ accessToken: "t" }));
    const s = store.getState().quickBooks;
    assert.equal(s.connectionsLoaded, false);
    assert.ok(s.statusError);
  });

  it("a 429 on a later refresh keeps the loaded list and company", async () => {
    stubGets(ok, 429, 429, 429);
    const store = makeStore();
    await store.dispatch(getMyQBConnections({ accessToken: "t" }));
    await store.dispatch(getMyQBConnections({ accessToken: "t" }));
    const s = store.getState().quickBooks;
    assert.equal(s.connectionsLoaded, true);
    assert.equal(s.connections.length, 1);
    assert.equal(s.qbConnectionId, "qb-1");
  });

  for (const status of [400, 404]) {
    it(`a ${status} still means no company`, async () => {
      const urls = stubGets(status);
      const store = makeStore();
      await store.dispatch(getMyQBConnections({ accessToken: "t" }));
      const s = store.getState().quickBooks;
      assert.equal(urls.length, 1);
      assert.equal(s.connectionsLoaded, true);
      assert.equal(s.connected, false);
      assert.equal(s.qbConnectionId, "");
      assert.deepEqual(s.connections, []);
    });
  }
});

describe("AppShell and the bank page", () => {
  it("AppShell tries the company list again after a failed first load", () => {
    const src = readFileSync(join(process.cwd(), "src/components/shell/AppShell.tsx"), "utf8");
    assert.match(src, /getMyQBConnections\.rejected\.match\(result\)\) timer = setTimeout\(load, \d+\)/);
  });

  it("the bank page asks for invoices only once the company is set", () => {
    const src = readFileSync(join(process.cwd(), "src/components/v2/bankTransactions/BankTransactionsContentV2.tsx"), "utf8");
    assert.match(src, /if \(qbConnectionId && noInvoices && !loading\) dispatch\(getInvoices\(\)\);[\s\S]{0,160}\}, \[qbConnectionId\]\);/);
  });
});
