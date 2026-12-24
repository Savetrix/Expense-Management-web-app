// Who may create or manage a forwarding address (H-05 / H-06).
//
// Only a CURRENT owner or admin of the company may create an address or change
// it, and the allow-listed owner email always comes from the backend, never from
// the request body.
//
// Run with: npm test
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import { POST } from "../app/api/inbound/aliases/route";
import { PATCH } from "../app/api/inbound/aliases/[id]/route";
import { GET as checkUsername } from "../app/api/inbound/username/route";
import { __resetAbuseStateForTests } from "../lib/customPlanEnquiry/abuse";
import { findOwnedConnection } from "../lib/inboundEmail/connections";
import { __resetInboundIdentityForTests } from "../lib/inboundEmail/identity";
import {
  __setInboundBlobIoForTests,
  createAlias,
  InboundWriteConflictError,
  listUserAliases,
  readAlias,
  type AliasRecord,
  type InboundBlobIo,
  type WritePrecondition,
} from "../lib/inboundEmail/store";

const realFetch = globalThis.fetch;
const ENV_KEYS = [
  "INBOUND_EMAIL_DOMAIN",
  "INBOUND_TOKEN_ENCRYPTION_KEY",
  "INBOUND_SERVICE_EMAIL",
  "INBOUND_SERVICE_PASSWORD",
] as const;
const savedEnv: Record<string, string | undefined> = {};

/** A JWT-shaped token (unsigned — nothing here verifies signatures). */
function jwtWith(payload: Record<string, unknown>): string {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.signature-not-checked-here`;
}

/** Create-only and If-Match aware, like the real adapter (copied from inboundEmailPipeline.test.ts). */
function memoryIo(): InboundBlobIo {
  const files = new Map<string, { text: string; etag: string }>();
  let counter = 0;
  return {
    async read(pathname) {
      const hit = files.get(pathname);
      return hit ? { text: hit.text, etag: hit.etag } : null;
    },
    async write(pathname: string, text: string, precondition: WritePrecondition) {
      const current = files.get(pathname);
      if (precondition.kind === "create" && current) throw new InboundWriteConflictError();
      if (precondition.kind === "match") {
        if (!current || current.etag !== precondition.etag) throw new InboundWriteConflictError();
      }
      counter += 1;
      files.set(pathname, { text, etag: `"etag-${counter}"` });
    },
    async remove(pathname) {
      files.delete(pathname);
    },
    async list(prefix) {
      return [...files.keys()].filter((key) => key.startsWith(prefix));
    },
  };
}

type Route = { status: number; body?: unknown };

/** Stub fetch by trailing path; returns the list of paths called. */
function stubUpstream(routes: Record<string, Route>): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const path = Object.keys(routes).find((candidate) => url.endsWith(candidate));
    calls.push(path ?? url);
    const route = path ? routes[path] : undefined;
    if (!route) return new Response("not stubbed", { status: 500 });
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), {
      status: route.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return calls;
}

const connections = (list: Array<Record<string, unknown>>): Route => ({
  status: 200,
  body: { data: { connections: list } },
});
const company = (role: string, status = "active") => ({ _id: "qb_1", name: "Acme Corp", role, status });

function upstream(overrides: Record<string, Route> = {}): string[] {
  return stubUpstream({
    "/users/me": { status: 404 },
    "/qb-connections": connections([company("owner")]),
    "/users/u1": { status: 200, body: { data: { _id: "u1", email: "owner@acme.test" } } },
    "/auth/login": { status: 200, body: { data: { accessToken: jwtWith({ id: "svc" }) } } },
    "/qb-connections/qb_1/members": {
      status: 200,
      body: {
        data: {
          owner: { userId: { _id: "u1", email: "owner@acme.test" } },
          members: [{ userId: { email: "svc@scantrix.test" }, inviteStatus: "accepted" }],
        },
      },
    },
    ...overrides,
  });
}

const TOKEN = jwtWith({ id: "u1" });

function post(body: unknown): Promise<Response> {
  return POST(
    new Request("http://x/api/inbound/aliases", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function patch(id: string, body: unknown): Promise<Response> {
  return PATCH(
    new Request(`http://x/api/inbound/aliases/${id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

async function seedAlias(): Promise<AliasRecord> {
  const record: AliasRecord = {
    version: 1,
    tokenHash: "a".repeat(64),
    localPart: "acme-corp",
    receivingAddress: "acme-corp@invoice.test",
    userId: "u1",
    ownerEmail: "owner@acme.test",
    ownerEmailVerified: true,
    additionalSenders: [],
    qbConnectionId: "qb_1",
    companyName: "Acme Corp",
    companySlug: "acme-corp",
    active: true,
    rotationVersion: 1,
    sealedRefreshToken: null,
    createdAt: new Date().toISOString(),
    revokedAt: null,
    lastUsedAt: null,
  };
  await createAlias(record);
  return record;
}

describe("inbound alias routes: owner/admin only, server-side owner email", () => {
  before(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.INBOUND_EMAIL_DOMAIN = "invoice.test";
    process.env.INBOUND_TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
    process.env.INBOUND_SERVICE_EMAIL = "svc@scantrix.test";
    process.env.INBOUND_SERVICE_PASSWORD = "pw";
  });
  after(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    __setInboundBlobIoForTests(null);
  });
  beforeEach(() => {
    __resetInboundIdentityForTests();
    __setInboundBlobIoForTests(memoryIo());
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("(a) refuses an accountant with 403, mints nothing and never logs the service account in", async () => {
    const calls = upstream({ "/qb-connections": connections([company("accountant")]) });
    const response = await post({ qbConnectionId: "qb_1" });
    assert.equal(response.status, 403);
    assert.deepEqual(await listUserAliases("u1"), []);
    assert.ok(!calls.includes("/auth/login"));
  });

  it("(b) ignores a browser-supplied ownerEmail: no server email → 400, no alias", async () => {
    upstream({ "/users/u1": { status: 404 } });
    const response = await post({ qbConnectionId: "qb_1", ownerEmail: "attacker@evil.test" });
    assert.equal(response.status, 400);
    assert.deepEqual(await listUserAliases("u1"), []);
  });

  it("(c) an owner gets an address allow-listing the server-side email", async () => {
    upstream();
    const response = await post({ qbConnectionId: "qb_1", ownerEmail: "attacker@evil.test" });
    assert.equal(response.status, 201);
    const [alias] = await listUserAliases("u1");
    assert.equal(alias.ownerEmail, "owner@acme.test");
    assert.equal(alias.ownerEmailVerified, true);
  });

  for (const [label, list] of [
    ["demoted to accountant", [company("accountant")]],
    ["removed from the company", []],
  ] as const) {
    it(`(d) PATCH senders → 403 when ${label}, senders unchanged`, async () => {
      const seeded = await seedAlias();
      upstream({ "/qb-connections": connections([...list]) });
      const response = await patch(seeded.tokenHash, {
        action: "senders",
        additionalSenders: ["x@ext.test"],
      });
      assert.equal(response.status, 403);
      assert.deepEqual((await readAlias(seeded.tokenHash))?.additionalSenders, []);
    });
  }

  it("(e) PATCH as admin on a reconnect_required company still updates senders", async () => {
    const seeded = await seedAlias();
    upstream({ "/qb-connections": connections([company("admin", "reconnect_required")]) });
    const response = await patch(seeded.tokenHash, {
      action: "senders",
      additionalSenders: ["x@ext.test"],
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await readAlias(seeded.tokenHash))?.additionalSenders, ["x@ext.test"]);
  });
  it("(f) a new address carries a random suffix, never the bare company name (L-31)", async () => {
    upstream();
    const response = await post({ qbConnectionId: "qb_1" });
    assert.equal(response.status, 201);
    const [alias] = await listUserAliases("u1");
    assert.match(alias.localPart, /^acme-corp-[a-z0-9]{6}$/);
  });

  it("(g) username look-ups are rate-limited per user, check and claim alike (L-31)", async () => {
    __resetAbuseStateForTests();
    upstream();
    const seeded = await seedAlias();
    const check = (i: number) =>
      checkUsername(
        new Request(`http://x/api/inbound/username?username=free-name-${i}`, {
          headers: { authorization: `Bearer ${TOKEN}` },
        }),
      );
    for (let i = 0; i < 30; i += 1) assert.equal((await check(i)).status, 200);
    assert.equal((await check(30)).status, 429);
    const response = await patch(seeded.tokenHash, { action: "username", username: "brand-new-name" });
    assert.equal(response.status, 429);
    assert.notEqual(await readAlias(seeded.tokenHash), null);
  });
});

describe("findOwnedConnection role check", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("refuses a contributor as not_manager", async () => {
    stubUpstream({ "/qb-connections": connections([company("contributor")]) });
    assert.deepEqual(await findOwnedConnection("t", "qb_1"), { ok: false, reason: "not_manager" });
  });

  it("checks the role before the connection status", async () => {
    stubUpstream({ "/qb-connections": connections([company("admin", "disconnected")]) });
    assert.deepEqual(await findOwnedConnection("t", "qb_1"), { ok: false, reason: "not_connected" });
  });

  it("accepts an active admin", async () => {
    stubUpstream({ "/qb-connections": connections([company("admin")]) });
    const lookup = await findOwnedConnection("t", "qb_1");
    assert.equal(lookup.ok, true);
  });
});
