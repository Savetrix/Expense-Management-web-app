// The backend's posting-token answer, as the bank routes see it (no DB, fetch stubbed).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { ledgerErrorResponse } from "../lib/bankFeeds/ledger";
import { companyState, getLedgerContext } from "../lib/bankFeeds/ledger/backend";
import { LedgerError } from "../lib/bankFeeds/ledger/types";

const realFetch = globalThis.fetch;
const realKey = process.env.WEB_APP_SERVICE_KEY;

beforeEach(() => {
  process.env.WEB_APP_SERVICE_KEY = "k";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.WEB_APP_SERVICE_KEY;
  else process.env.WEB_APP_SERVICE_KEY = realKey;
});

describe("getLedgerContext", () => {
  it("turns the backend's 402 into a 'subscription' error with its message", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, message: "An active subscription is required to perform this action.", data: { code: "SUBSCRIPTION_REQUIRED" } }), { status: 402 });
    await assert.rejects(getLedgerContext("t", "qb-1"), (e) => e instanceof LedgerError && e.code === "subscription" && /active subscription/.test(e.message));
  });

  it("answers a 'subscription' error with 402 and reason 'subscription'", async () => {
    const res = ledgerErrorResponse(new LedgerError("x", "definite", "subscription"));
    assert.equal(res.status, 402);
    const body = (await res.json()) as { reason?: string };
    assert.equal(body.reason, "subscription");
  });
});

describe("companyState", () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const answer = (status: number, body: unknown) => {
    calls.length = 0;
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) } });
      return new Response(JSON.stringify(body), { status });
    };
  };

  it("returns the backend's state, asked with the service key and no user token", async () => {
    answer(200, { data: { state: "deleted" } });
    assert.equal(await companyState("qb-1"), "deleted");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/accounting/service/connections/qb-1/state"));
    assert.equal(calls[0].headers["X-Service-Key"], "k");
    assert.equal(calls[0].headers.Authorization, undefined);
  });

  it("returns null for not_found, a 404, a 500 or an unreachable backend", async () => {
    answer(200, { data: { state: "not_found" } });
    assert.equal(await companyState("qb-1"), null);
    answer(404, { success: false });
    assert.equal(await companyState("qb-1"), null);
    answer(500, { success: false });
    assert.equal(await companyState("qb-1"), null);
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    assert.equal(await companyState("qb-1"), null);
  });

  it("returns null without asking when the service key isn't set", async () => {
    answer(200, { data: { state: "deleted" } });
    delete process.env.WEB_APP_SERVICE_KEY;
    assert.equal(await companyState("qb-1"), null);
    assert.equal(calls.length, 0);
  });
});
