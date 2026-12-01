// Chat step 3 (30 Nov chat brief): the chat can post or exclude bank lines,
// approve or reject reimbursements, publish prepayments and remove a team
// member — each only after the person clicks Confirm, and each with the same
// checks as its screen. Bank lines live in the local test replica set.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import axios from "axios";

import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { __resetBankDoorForTests } from "../lib/bankFeeds/door";
import { importCsv } from "../lib/bankFeeds/transactions";
import { DESTRUCTIVE_TOOLS, WRITE_TOOLS, callTool } from "../lib/chatbot/tools";
import { excludeBankLine, listBankLines, postBankLine, rejectReimbursement, removeTeamMember } from "../lib/chatbot/workTools";
import { BANK_TEST_DB_NAME, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

const ME = "user-chat";
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME })).toString("base64url")}.s`;
const QB = "qb-chat-a";
const OTHER = "qb-chat-b";
const NEW_WRITES = ["post_bank_line", "exclude_bank_line", "approve_reimbursement", "reject_reimbursement", "publish_prepayment", "remove_team_member"];

type Calls = { method: string; path: string; body: unknown }[];

/** The backend: the person's companies (role per test) and, for team tests, the member list. */
function stubBackend(role: string, calls: Calls) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname.replace(/^.*\/api/, ""), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname.endsWith("/qb-connections")) {
      return ok({ connections: [{ _id: QB, name: "Chat A", status: "active", role }, { _id: OTHER, name: "Chat B", status: "active", role: "owner" }] });
    }
    if (url.pathname.endsWith(`/qb-connections/${QB}/members`) && method === "GET") {
      return ok({
        owner: { userId: { _id: "user-owner", email: "owner@example.com" } },
        members: [
          { _id: "m-me", userId: { _id: ME, email: "me@example.com" }, role },
          { _id: "m-acc", userId: { _id: "user-acc", email: "acc@example.com" }, role: "accountant" },
          { _id: "m-adm", userId: { _id: "user-adm", email: "adm@example.com" }, role: "admin" },
        ],
      });
    }
    if (method === "DELETE") return ok({});
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

describe("Chat step 3: every change asks first", () => {
  const realFetch = globalThis.fetch;
  const realPost = axios.post;
  afterEach(() => {
    globalThis.fetch = realFetch;
    (axios as unknown as Record<string, unknown>).post = realPost;
  });

  it("each new change is a confirmed, recorded action", () => {
    for (const name of NEW_WRITES) {
      assert.ok(DESTRUCTIVE_TOOLS.has(name), `${name} asks for a click`);
      assert.ok(WRITE_TOOLS.has(name), `${name} is recorded`);
    }
  });

  it("without the person's click nothing is called and nothing changes", async () => {
    const calls: Calls = [];
    stubBackend("owner", calls);
    (axios as unknown as Record<string, unknown>).post = async () => {
      throw new Error("must not be called");
    };
    const args: Record<string, Record<string, unknown>> = {
      post_bank_line: { transactionId: "00000000-0000-4000-8000-000000000001", confirm: true },
      exclude_bank_line: { transactionId: "00000000-0000-4000-8000-000000000001", confirm: true },
      approve_reimbursement: { kind: "claim", id: "c1", expectedTotal: 10, confirm: true },
      reject_reimbursement: { kind: "claim", id: "c1", reason: "No receipt", confirm: true },
      publish_prepayment: { prepaymentId: "p1", confirm: true },
      remove_team_member: { email: "acc@example.com", confirm: true },
    };
    for (const name of NEW_WRITES) {
      const result = (await callTool(name, args[name], TOKEN, QB, { requestId: "r1", pendingTickets: [] })) as Record<string, unknown>;
      // Either the Confirm button, or a refusal from the early checks (no bank store in this test): never a change.
      assert.ok(result.confirmationRequired === true || result.success === false, name);
    }
    assert.deepEqual(calls.filter((c) => c.method !== "GET"), [], "no change was sent");
  });

  it("refusals that need no click come before the Confirm button, not after it", async () => {
    __resetBankDoorForTests();
    const calls: Calls = [];
    stubBackend("accountant", calls);
    const remove = (await callTool("remove_team_member", { email: "acc@example.com", confirm: true }, TOKEN, QB, { requestId: "r2", pendingTickets: [] })) as Record<string, unknown>;
    assert.equal(remove.confirmationRequired, undefined);
    assert.match(String(remove.message), /owner or an admin/);
    const reject = (await callTool("reject_reimbursement", { kind: "claim", id: "c1", confirm: true }, TOKEN, QB, { requestId: "r3", pendingTickets: [] })) as Record<string, unknown>;
    assert.equal(reject.confirmationRequired, undefined);
    assert.deepEqual(reject.needs, ["reason"]);
  });

  it("a rejection needs the person's reason, before anything is sent", async () => {
    const calls: Calls = [];
    stubBackend("owner", calls);
    const result = (await rejectReimbursement(TOKEN, QB, { kind: "claim", id: "c1", reason: "  " })) as Record<string, unknown>;
    assert.deepEqual(result.needs, ["reason"]);
    assert.equal(calls.length, 0);
  });
});

describe("Chat step 3: removing a team member follows the Team screen's rules", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => __resetBankDoorForTests());
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("an owner removes an accountant, found by email", async () => {
    const calls: Calls = [];
    stubBackend("owner", calls);
    const result = (await removeTeamMember(TOKEN, QB, { email: "ACC@example.com" })) as Record<string, unknown>;
    assert.equal(result.success, true);
    assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.path), [`/qb-connections/${QB}/members/m-acc`]);
  });

  it("refuses: an accountant removing anyone, an admin removing an admin, the owner, yourself, someone not on the team", async () => {
    const cases: [string, string, RegExp][] = [
      ["accountant", "acc@example.com", /owner or an admin/],
      ["admin", "adm@example.com", /Only the owner can remove an admin/],
      ["owner", "owner@example.com", /owner can't be removed/],
      ["owner", "me@example.com", /can't remove yourself/],
      ["owner", "nobody@example.com", /Nobody with that email/],
    ];
    for (const [role, email, message] of cases) {
      __resetBankDoorForTests();
      const calls: Calls = [];
      stubBackend(role, calls);
      const result = (await removeTeamMember(TOKEN, QB, { email })) as Record<string, unknown>;
      assert.equal(result.success, false, `${role} ${email}`);
      assert.match(String(result.message), message);
      assert.equal(calls.filter((c) => c.method === "DELETE").length, 0, `${role} ${email}: nothing removed`);
    }
  });
});

// ── bank lines, on the database ──────────────────────────────────────────

const DB_URL = process.env.BANK_TEST_MONGODB_URI;

describe("Chat step 3: bank lines, on the database", { skip: DB_URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  const realFetch = globalThis.fetch;
  const saved = { uri: process.env.BANK_MONGODB_URI, name: process.env.BANK_MONGODB_DB, on: process.env.BANK_FEEDS_ENABLED };
  before(async () => {
    process.env.BANK_MONGODB_URI = DB_URL;
    process.env.BANK_MONGODB_DB = BANK_TEST_DB_NAME;
    process.env.BANK_FEEDS_ENABLED = "true";
    await resetBankTestDatabase(DB_URL!);
    db = await openTestDb(DB_URL!);
  });
  after(async () => {
    process.env.BANK_MONGODB_URI = saved.uri;
    process.env.BANK_MONGODB_DB = saved.name;
    process.env.BANK_FEEDS_ENABLED = saved.on;
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    __resetBankDoorForTests();
    await clearBankTestData(db);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function seed() {
    const rows = [
      { date: "2026-11-02", description: "UBER TRIP 1", amount: -12.5 },
      { date: "2026-11-05", description: "STAPLES 22", amount: -40 },
      { date: "2026-11-09", description: "UBER TRIP 2", amount: -8 },
    ];
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Chequing", rows, currency: "CAD" });
    await importCsv(db, { qbConnectionId: OTHER, userId: "u1", accountLabel: "Chequing", rows: [{ date: "2026-11-10", description: "UBER OTHER CO", amount: -1 }], currency: "CAD" });
    return (await db.txns.find({ qbConnectionId: QB }).sort({ date: 1 }).toArray()).map((t) => t._id);
  }

  it("lists lines to review, newest first, this company only, with a search", async () => {
    await seed();
    stubBackend("accountant", []);
    const all = (await listBankLines(TOKEN, QB, {})) as { total: number; lines: { description: string; amount: number }[] };
    assert.equal(all.total, 3);
    assert.deepEqual(all.lines.map((l) => [l.description, l.amount]), [["UBER TRIP 2", -8], ["STAPLES 22", -40], ["UBER TRIP 1", -12.5]]);
    const uber = (await listBankLines(TOKEN, QB, { search: "uber" })) as { total: number };
    assert.equal(uber.total, 2, "the other company's Uber line is not included");
  });

  it("exclude: the line leaves To review; a contributor can't", async () => {
    const ids = await seed();
    stubBackend("accountant", []);
    const done = (await excludeBankLine(TOKEN, QB, { transactionId: ids[0] })) as Record<string, unknown>;
    assert.equal(done.success, true);
    assert.equal((await db.txns.findOne({ _id: ids[0] }))?.status, "excluded");

    __resetBankDoorForTests();
    stubBackend("contributor", []);
    const refused = (await excludeBankLine(TOKEN, QB, { transactionId: ids[1] })) as Record<string, unknown>;
    assert.equal(refused.success, false);
    assert.equal((await db.txns.findOne({ _id: ids[1] }))?.status, "review");
  });

  it("post: a line with no GL account is refused before anything is sent", async () => {
    const ids = await seed();
    stubBackend("owner", []);
    const result = (await postBankLine(TOKEN, QB, { transactionId: ids[1] })) as Record<string, unknown>;
    assert.equal(result.success, false);
    assert.match(String(result.message), /GL account/);
    assert.equal((await db.txns.findOne({ _id: ids[1] }))?.postingStatus, null);
  });

  it("an id that isn't a bank line is refused without a database call", async () => {
    stubBackend("owner", []);
    const result = (await excludeBankLine(TOKEN, QB, { transactionId: "../../etc" })) as Record<string, unknown>;
    assert.equal(result.success, false);
  });
});
