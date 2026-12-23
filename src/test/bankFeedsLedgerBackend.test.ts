// The backend's posting-token answer, as the bank routes see it (no DB, fetch stubbed).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { ledgerErrorResponse } from "../lib/bankFeeds/ledger";
import { getLedgerContext } from "../lib/bankFeeds/ledger/backend";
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
