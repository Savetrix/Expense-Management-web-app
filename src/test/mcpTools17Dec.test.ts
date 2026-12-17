// 17 Dec (Saurabh): the chat and Claude have the same tools and they behave
// the same way. The MCP connector's tool list is made from the chat's; through
// the MCP a change first answers with a preview and a token, runs only when
// called again with that token, and is logged "via Claude". Bank tools run on
// the local test replica set.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { __resetBankDoorForTests } from "../lib/bankFeeds/door";
import { importCsv } from "../lib/bankFeeds/transactions";
import { agentToolDefinitions, renderSharedToolsFile } from "../lib/chatbot/agentTools";
import { getBankLine, importBankStatement, markBankLineTransfer, notATransfer, restoreBankLine } from "../lib/chatbot/bankTools";
import { ConsumedOperations } from "../lib/chatbot/consent";
import { DESTRUCTIVE_TOOLS, TOOL_NAMES, WRITE_TOOLS, callTool } from "../lib/chatbot/tools";
import { listBankLines } from "../lib/chatbot/workTools";
import { BANK_TEST_DB_NAME, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

describe("17 Dec: one tool list for the chat and the MCP", () => {
  it("the MCP's generated list is the chat's list (run `npm run mcp:tools` after changing a chat tool)", () => {
    const file = readFileSync(new URL("../../mcp/mcp-server/src/tools/shared.generated.ts", import.meta.url), "utf8");
    assert.equal(file, renderSharedToolsFile());
  });

  it("every chat tool is offered; every change asks first except the three syncs", () => {
    const defs = agentToolDefinitions();
    assert.deepEqual(defs.map((d) => d.name).sort(), [...TOOL_NAMES].sort());
    const noAsk = defs.filter((d) => d.write && !d.confirm).map((d) => d.name).sort();
    assert.deepEqual(noAsk, ["sync_accounts", "sync_bank_account", "sync_tax_codes"]);
    for (const d of defs) {
      assert.equal(d.write, WRITE_TOOLS.has(d.name), d.name);
      const props = (d.parameters as { properties: Record<string, unknown>; required?: string[] }).properties;
      assert.equal("confirm" in props, false, `${d.name}: the MCP's yes is the token, not a flag`);
      assert.equal("confirmationToken" in props, d.confirm, `${d.name} confirmationToken`);
      assert.doesNotMatch(d.description, /(?<![A-Za-z_])(list_vendors|list_bank_lines|get_bank_line)\b/, `${d.name}: names in descriptions are the MCP's`);
    }
  });
});

// ── through the MCP, on the database ─────────────────────────────────────

const DB_URL = process.env.BANK_TEST_MONGODB_URI;
const ME = "user-mcp";
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME })).toString("base64url")}.s`;
const QB = "qb-mcp-a";

/** The backend: the person's company with a role; anything else is "not found". */
function stubBackend(role: string) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/qb-connections")) {
      return new Response(JSON.stringify({ success: true, data: { connections: [{ _id: QB, name: "MCP A", status: "active", role }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

describe("17 Dec: bank tools, through the MCP and on their own", { skip: DB_URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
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
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Chequing", rows: [
      { date: "2026-12-02", description: "UBER TRIP", amount: -12.5 },
      { date: "2026-12-03", description: "TRANSFER TO SAVINGS", amount: -500 },
    ], currency: "CAD" });
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Savings", rows: [{ date: "2026-12-03", description: "TRANSFER FROM CHEQUING", amount: 500 }], currency: "CAD" });
    const lines = await db.txns.find({ qbConnectionId: QB }).toArray();
    const by = (d: string) => lines.find((l) => l.description === d)!._id;
    return { uber: by("UBER TRIP"), out: by("TRANSFER TO SAVINGS"), in: by("TRANSFER FROM CHEQUING") };
  }

  const mcp = (requestId: string, audited: string[]) => ({
    channel: "mcp" as const,
    requestId,
    consumed: new ConsumedOperations(),
    audit: async (tool: string) => {
      audited.push(tool);
    },
  });

  it("a change shows a preview and a token first, then runs once with the token, logged via Claude", async () => {
    const ids = await seed();
    stubBackend("accountant");
    const audited: string[] = [];
    const ask = (await callTool("exclude_bank_line", { transactionId: ids.uber }, TOKEN, QB, mcp("req-1", audited))) as Record<string, unknown>;
    assert.equal(ask.confirmationRequired, true);
    assert.match(String(ask.preview), /UBER TRIP/);
    assert.match(String(ask.preview), /12\.50/);
    assert.equal((await db.txns.findOne({ _id: ids.uber }))?.status, "review", "nothing changed before the yes");

    const other = (await callTool("exclude_bank_line", { transactionId: ids.out, confirmationToken: ask.confirmationToken }, TOKEN, QB, mcp("req-2", audited))) as Record<string, unknown>;
    assert.equal(other.success, false, "a yes for one line doesn't work for another");
    assert.equal((await db.txns.findOne({ _id: ids.out }))?.status, "review");

    const done = (await callTool("exclude_bank_line", { transactionId: ids.uber, confirmationToken: ask.confirmationToken }, TOKEN, QB, mcp("req-3", audited))) as Record<string, unknown>;
    assert.equal(done.success, true);
    assert.equal((await db.txns.findOne({ _id: ids.uber }))?.status, "excluded");
    assert.deepEqual(audited, ["exclude_bank_line"]);
    const event = await db.events.findOne({ qbConnectionId: QB, transactionId: ids.uber }, { sort: { at: -1 } });
    assert.equal(event?.source, "claude");
    assert.deepEqual([(event?.detail as Record<string, unknown>)?.via, (event?.detail as Record<string, unknown>)?.channel], ["Claude", "mcp"]);
  });

  it("restore: an excluded line goes back to To review", async () => {
    const ids = await seed();
    stubBackend("accountant");
    await db.txns.updateOne({ _id: ids.uber }, { $set: { status: "excluded" } });
    const done = (await restoreBankLine(TOKEN, QB, { transactionId: ids.uber })) as Record<string, unknown>;
    assert.equal(done.success, true);
    assert.equal((await db.txns.findOne({ _id: ids.uber }))?.status, "review");
    const excluded = (await listBankLines(TOKEN, QB, { tab: "excluded" })) as { total: number };
    assert.equal(excluded.total, 0);
  });

  it("get_bank_line offers the opposite line in another account as the transfer partner", async () => {
    const ids = await seed();
    stubBackend("accountant");
    const line = (await getBankLine(TOKEN, QB, { transactionId: ids.out }, async () => [])) as Record<string, unknown>;
    const partners = (line.possibleTransferPartners ?? []) as { transactionId: string }[];
    assert.deepEqual(partners.map((p) => p.transactionId), [ids.in]);
  });

  it("transfer: both sides are marked; amounts must match; 'not this' keeps them apart", async () => {
    const ids = await seed();
    stubBackend("contributor");
    const refused = (await markBankLineTransfer(TOKEN, QB, { transactionId: ids.out, otherTransactionId: ids.in })) as Record<string, unknown>;
    assert.equal(refused.success, false, "a contributor can't code lines");

    __resetBankDoorForTests();
    stubBackend("accountant");
    const wrong = (await markBankLineTransfer(TOKEN, QB, { transactionId: ids.uber, otherTransactionId: ids.in })) as Record<string, unknown>;
    assert.match(String(wrong.message), /same amount/);
    // Sending to the books fails in this test (no backend), so the lines stay marked and can be sent again.
    await markBankLineTransfer(TOKEN, QB, { transactionId: ids.out, otherTransactionId: ids.in });
    assert.equal((await db.txns.findOne({ _id: ids.out }))?.status, "transfer");
    assert.equal((await db.txns.findOne({ _id: ids.in }))?.status, "transfer");

    await db.txns.updateMany({ _id: { $in: [ids.out, ids.in] } }, { $set: { status: "review" } });
    const apart = (await notATransfer(TOKEN, QB, { transactionId: ids.out, otherTransactionId: ids.in })) as Record<string, unknown>;
    assert.equal(apart.success, true);
    const line = (await getBankLine(TOKEN, QB, { transactionId: ids.out }, async () => [])) as Record<string, unknown>;
    assert.deepEqual(line.possibleTransferPartners ?? [], []);
  });

  it("import: rows from a statement land in To review; the same rows again are skipped", async () => {
    stubBackend("accountant");
    const rows = [{ date: "2026-12-05", description: "COFFEE", amount: -4.25 }, { date: "2026-12-06", description: "REFUND", amount: 20 }];
    const first = (await importBankStatement(TOKEN, QB, { accountName: "Visa", rows })) as Record<string, unknown>;
    assert.match(String(first.message), /Imported 2 lines into Visa/);
    const again = (await importBankStatement(TOKEN, QB, { accountName: "Visa", rows })) as Record<string, unknown>;
    assert.match(String(again.message), /Imported 0 lines.*2 already there/);
    const bad = (await importBankStatement(TOKEN, QB, { accountName: "Visa", rows: [{ date: "5 Dec", amount: 1 }] })) as Record<string, unknown>;
    assert.equal(bad.success, false);
    assert.equal(await db.txns.countDocuments({ qbConnectionId: QB }), 2);
  });
});

describe("17 Dec: every confirmed tool is a recorded write", () => {
  it("DESTRUCTIVE_TOOLS is inside WRITE_TOOLS", () => {
    for (const name of DESTRUCTIVE_TOOLS) assert.ok(WRITE_TOOLS.has(name), name);
  });
});
