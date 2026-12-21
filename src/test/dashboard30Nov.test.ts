// 30 Nov: the new Dashboard ("Needs your attention" + the chat box) and the
// chat's two new tools. Backend calls are answered by a stub; bank lines live
// in the local test replica set (BANK_TEST_MONGODB_URI), like the other bank tests.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import axios from "axios";

import { runChatTurn } from "../components/chatbot/chatTurn";
import { tabOf } from "../components/v2/bankTransactions/listView";
import { __closeBankDbForTests, type Db } from "../lib/bankFeeds/db";
import { __resetBankDoorForTests, type CallerConnection } from "../lib/bankFeeds/door";
import { readFeatures, setFeatures } from "../lib/bankFeeds/settings";
import { importCsv, listTransactions } from "../lib/bankFeeds/transactions";
import { auditDetail } from "../lib/chatbot/audit";
import { CONFIRM_MARKER } from "../lib/chatbot/confirmMarker";
import { ConsumedOperations, mintConsentTicket } from "../lib/chatbot/consent";
import { callTool } from "../lib/chatbot/tools";
import { orderCards } from "../lib/dashboard/cards";
import { computePending, countBankToReview, visibleCards } from "../lib/dashboard/pending";
import { BANK_TEST_DB_NAME, clearBankTestData, openTestDb, resetBankTestDatabase } from "./helpers/bankTestDb";

// Shaped like a sign-in token: the role check reads the user id from it (door.ts userIdFromToken).
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: "user-dash" })).toString("base64url")}.s`;
const QB = "qb-dash-a";
const OTHER = "qb-dash-b";

// ── backend stub ─────────────────────────────────────────────────────────

const realFetch = globalThis.fetch;
type Seen = { path: string; qb: string | null };

function stubBackend(opts: { role?: string; pageAccess?: string[] | null; invoices?: number; pending?: number; claims?: number | "fail"; prepayments?: string[]; delayMs?: number } = {}) {
  const seen: Seen[] = [];
  const invoices = Array.from({ length: opts.invoices ?? 3 }, (_, i) => ({ postedStatus: i < (opts.pending ?? 1) ? "pending" : "auto" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    seen.push({ path: url.pathname.replace(/^.*\/api/, "") + url.search, qb: headers.get("x-qb-id") });
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname.endsWith("/qb-connections")) {
      return ok({
        connections: [
          { _id: QB, name: "Dash A", status: "active", role: opts.role ?? "owner", ...(opts.pageAccess !== undefined ? { pageAccess: opts.pageAccess } : {}) },
          { _id: OTHER, name: "Dash B", status: "active", role: "owner" },
        ],
      });
    }
    if (url.pathname.endsWith("/invoices")) {
      const page = Number(url.searchParams.get("page") || 1);
      const limit = Number(url.searchParams.get("limit") || 100);
      return ok({ invoices: invoices.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: invoices.length, totalPages: Math.max(1, Math.ceil(invoices.length / limit)) } });
    }
    if (url.pathname.endsWith("/expense-claims/summary")) {
      return opts.claims === "fail" ? new Response("{}", { status: 500 }) : ok({ assignedToMe: opts.claims ?? 0, claims: 0, trips: 0 });
    }
    if (url.pathname.endsWith("/month-end/prepayments")) return ok({ prepayments: (opts.prepayments ?? []).map((displayStatus) => ({ displayStatus })) });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return seen;
}

const restoreFetch = () => {
  globalThis.fetch = realFetch;
};

// ── who sees which card ──────────────────────────────────────────────────

describe("Needs your attention: cards follow the person's role", () => {
  const as = (role: CallerConnection["role"], pageAccess: string[] | null = null) => ({ role, pageAccess });

  it("owners and accountants see all four; with bank feeds off, no bank card", () => {
    assert.deepEqual(visibleCards(as("owner"), true), ["invoices", "bank", "reimbursements", "monthEnd"]);
    assert.deepEqual(visibleCards(as("accountant"), true), ["invoices", "bank", "reimbursements", "monthEnd"]);
    assert.deepEqual(visibleCards(as("owner"), false), ["invoices", "reimbursements", "monthEnd"]);
  });

  it("a contributor never sees bank or month end, and only the pages they were given", () => {
    assert.deepEqual(visibleCards(as("contributor"), true), ["invoices", "reimbursements"]);
    assert.deepEqual(visibleCards(as("contributor", ["dashboard", "invoices", "expense-claims"]), true), ["invoices", "reimbursements"]);
    assert.deepEqual(visibleCards(as("contributor", ["dashboard", "invoices"]), true), ["invoices"]);
  });

  it("waiting work comes first, then rows that couldn't load; a feature with nothing waiting is left out", () => {
    const card = (key: "invoices" | "bank" | "reimbursements" | "monthEnd", count: number | null) => ({ key, count, error: count === null ? "x" : null, href: "/", items: [] });
    const order = orderCards([card("invoices", 0), card("bank", null), card("reimbursements", 3), card("monthEnd", 1)]).map((c) => c.key);
    assert.deepEqual(order, ["reimbursements", "monthEnd", "bank"]);
    assert.deepEqual(orderCards([card("invoices", 0), card("bank", 0)]), []);
  });
});

// ── the chat turn (shared by the header panel and the Dashboard box) ─────

describe("Dashboard chat box: one turn sends the message and shows the reply", () => {
  const streamOf = (...chunks: string[]) =>
    new Response(new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk)); c.close(); } }), { status: 200 });

  it("sends the text with the history and streams the reply into the conversation", async () => {
    const actions: { type?: string; payload?: unknown }[] = [];
    let sent: Record<string, unknown> = {};
    const result = await runChatTurn((a) => actions.push(a as never), {
      text: "What's pending today?",
      history: [{ role: "user", content: "hi" }],
      extra: { companyName: "Dash A" },
      post: async (body) => {
        sent = JSON.parse(body);
        return streamOf("Pending today: ", "2 invoices to review.");
      },
    });
    assert.equal(sent.message, "What's pending today?");
    assert.deepEqual(sent.history, [{ role: "user", content: "hi" }]);
    assert.equal(sent.companyName, "Dash A");
    const types = actions.map((a) => a.type).filter(Boolean);
    assert.deepEqual(types.slice(0, 2), ["chat/sendMessage", "chat/startAssistantMessage"]);
    assert.ok(types.includes("chat/streamCompleted"));
    const shown = actions.filter((a) => a.type === "chat/appendAssistantChunk").map((a) => (a.payload as { delta: string }).delta).join("");
    assert.equal(shown, "Pending today: 2 invoices to review.");
    assert.equal(result.confirm, null);
    assert.ok(actions.some((a) => typeof a === "function"), "the conversation is saved after the turn");
  });

  it("a reply that asks to confirm is handed back for the confirm dialog; a failed request shows its error", async () => {
    const actions: { type?: string; payload?: unknown }[] = [];
    const ask = await runChatTurn((a) => actions.push(a as never), {
      text: "invite", history: [], extra: {},
      post: async () => streamOf(`I'm about to invite Demo at demo@example.com as an accountant.\n${CONFIRM_MARKER}`),
    });
    assert.match(ask.confirm?.description ?? "", /invite Demo/);
    const failed = await runChatTurn((a) => actions.push(a as never), {
      text: "hi", history: [], extra: {},
      post: async () => new Response(JSON.stringify({ error: "Too many requests. Please slow down." }), { status: 429 }),
    });
    assert.equal(failed.confirm, null);
    assert.deepEqual(actions.find((a) => a.type === "chat/streamFailed")?.payload, "Too many requests. Please slow down.");
  });
});

// ── invite_team_member: asks before it acts ──────────────────────────────

describe("Chat: add a team member", () => {
  const realPost = axios.post;
  let posts: { path: string; body: unknown }[] = [];
  beforeEach(() => {
    __resetBankDoorForTests();
    posts = [];
    (axios as unknown as Record<string, unknown>).post = async (path: string, body: unknown) => {
      posts.push({ path, body });
      return { data: { data: {} } };
    };
  });
  afterEach(() => {
    (axios as unknown as Record<string, unknown>).post = realPost;
    restoreFetch();
  });

  it("without an email it asks for it, before any confirmation and without calling the backend", async () => {
    const seen = stubBackend();
    const result = (await callTool("invite_team_member", { name: "Demo Tester", confirm: true }, TOKEN, QB, { requestId: "r1", pendingTickets: [] })) as Record<string, unknown>;
    assert.equal(result.success, false);
    assert.deepEqual(result.needs, ["email"]);
    assert.match(String(result.message), /email/);
    assert.equal(result.confirmationRequired, undefined, "no confirmation is asked for an invite that can't go out");
    assert.equal(posts.length, 0);
    assert.equal(seen.length, 0, "no backend call at all");
  });

  it("without the name it asks for the name too", async () => {
    stubBackend();
    const result = (await callTool("invite_team_member", { email: "x@example.com", confirm: true }, TOKEN, QB)) as Record<string, unknown>;
    assert.deepEqual(result.needs, ["name"]);
    assert.equal(posts.length, 0);
  });

  it("an accountant can't invite; an admin can't invite another admin", async () => {
    stubBackend({ role: "accountant" });
    const asAccountant = (await callTool("invite_team_member", { name: "A", email: "a@example.com", confirm: true }, TOKEN, QB)) as Record<string, unknown>;
    assert.match(String(asAccountant.message), /Only an owner or admin/);
    __resetBankDoorForTests();
    stubBackend({ role: "admin" });
    const adminInvitesAdmin = (await callTool("invite_team_member", { name: "B", email: "b@example.com", role: "admin", confirm: true }, TOKEN, QB)) as Record<string, unknown>;
    assert.match(String(adminInvitesAdmin.message), /Only the owner can invite another admin/);
    assert.equal(posts.length, 0);
  });

  it("with name and email it asks the person to confirm first, then invites once and records it", async () => {
    stubBackend({ role: "owner" });
    const args = { name: "Demo Tester", email: "demo.tester@example.com", confirm: true };
    const first = (await callTool("invite_team_member", args, TOKEN, QB, { requestId: "req-earlier", pendingTickets: [] })) as Record<string, unknown>;
    assert.equal(first.confirmationRequired, true);
    assert.equal(posts.length, 0, "nothing sent before the click");

    const audited: { tool: string; args: Record<string, unknown> }[] = [];
    const ticket = mintConsentTicket("invite_team_member", args, TOKEN, "req-earlier");
    const done = (await callTool("invite_team_member", args, TOKEN, QB, {
      userConfirmed: true, requestId: "req-now", consumed: new ConsumedOperations(), confirmedTicket: ticket,
      audit: async (tool, a) => { audited.push({ tool, args: a }); },
    })) as Record<string, unknown>;
    assert.equal(done.success, true);
    assert.deepEqual(posts, [{ path: `/qb-connections/${QB}/members`, body: { email: "demo.tester@example.com", role: "accountant" } }]);
    assert.equal(audited.length, 1);
    assert.deepEqual(auditDetail(audited[0].tool, audited[0].args), { via: "Claude", channel: "chat", tool: "invite_team_member", email: "demo.tester@example.com", role: "accountant" });
  });

  it("an audit record keeps only ids for other tools, never the whole request", () => {
    assert.deepEqual(auditDetail("update_invoice", { invoiceId: "inv-1", extractedData: { totalAmount: 9 } }), { via: "Claude", channel: "chat", tool: "update_invoice", invoiceId: "inv-1" });
  });
});

// ── counts, on the database ──────────────────────────────────────────────

const DB_URL = process.env.BANK_TEST_MONGODB_URI;

describe("Needs your attention, on the database", { skip: DB_URL ? false : "BANK_TEST_MONGODB_URI not set" }, () => {
  let db: Db;
  const savedEnv = { uri: process.env.BANK_MONGODB_URI, name: process.env.BANK_MONGODB_DB };
  before(async () => {
    // The chat tool opens the store from these settings: point them at the test database.
    process.env.BANK_MONGODB_URI = DB_URL;
    process.env.BANK_MONGODB_DB = BANK_TEST_DB_NAME;
    await resetBankTestDatabase(DB_URL!);
    db = await openTestDb(DB_URL!);
  });
  after(async () => {
    process.env.BANK_MONGODB_URI = savedEnv.uri;
    process.env.BANK_MONGODB_DB = savedEnv.name;
    await __closeBankDbForTests();
  });
  beforeEach(async () => {
    __resetBankDoorForTests();
    await clearBankTestData(db);
  });
  afterEach(restoreFetch);

  /** Lines in every state the bank screen knows, in company QB, plus some in OTHER. */
  async function seedBank() {
    const rows = Array.from({ length: 12 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, description: `SHOP ${i}`, amount: -(i + 1) }));
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Chequing", rows, currency: "CAD" });
    await importCsv(db, { qbConnectionId: OTHER, userId: "u1", accountLabel: "Chequing", rows: rows.slice(0, 5), currency: "CAD" });
    const ids = (await db.txns.find({ qbConnectionId: QB }).sort({ date: 1 }).toArray()).map((t) => t._id);
    const set = (i: number, $set: Record<string, unknown>) => db.txns.updateOne({ _id: ids[i] }, { $set });
    await set(0, { status: "ready", postingStatus: "posted" });
    await set(1, { status: "ready", postingStatus: "processing" });
    await set(2, { status: "ready", postingStatus: "failed" });
    await set(3, { status: "ready", postingStatus: null });
    await set(4, { status: "matched" });
    await set(5, { status: "transfer" });
    await set(6, { status: "excluded" });
    await set(7, { removedAt: new Date() });
  }

  it("the bank count is exactly the bank screen's To review tab", async () => {
    await seedBank();
    const onScreen = (await listTransactions(db, QB)).filter((t) => tabOf(t as Parameters<typeof tabOf>[0]) === "review").length;
    assert.equal(await countBankToReview(db, QB), onScreen);
    assert.equal(onScreen, 6, "4 to review + 1 failed + 1 never sent");
  });

  it("each card counts what its screen shows, and one company never sees another's data", async () => {
    await seedBank();
    const seen = stubBackend({ invoices: 150, pending: 30, claims: 3, prepayments: ["review", "active", "review"] });
    const summary = await computePending({ db, accessToken: TOKEN, connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: true });
    assert.deepEqual(summary.cards.map((c) => [c.key, c.count]), [["invoices", 30], ["bank", 6], ["reimbursements", 3], ["monthEnd", 2]]);
    assert.ok(seen.length > 0 && seen.every((s) => s.qb === QB), "every backend call is for this company only");
    assert.ok(seen.some((s) => s.path.includes("page=2")), "every invoice page is read: the backend ignores a status filter");

    const other = await computePending({ db, accessToken: TOKEN, connection: { id: OTHER, role: "owner", pageAccess: null }, bankFeedsOn: true });
    assert.equal(other.cards.find((c) => c.key === "bank")?.count, 5, "company B counts only its own lines");
  });

  it("one source failing shows on its own card; the others still load", async () => {
    stubBackend({ claims: "fail" });
    const summary = await computePending({ db, accessToken: TOKEN, connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: true });
    const claims = summary.cards.find((c) => c.key === "reimbursements");
    assert.equal(claims?.count, null);
    assert.ok(claims?.error);
    assert.equal(summary.cards.find((c) => c.key === "invoices")?.count, 1);
  });

  it("\"what's pending?\" in the chat gives the same numbers as the cards", async () => {
    await seedBank();
    stubBackend({ invoices: 40, pending: 7, claims: 2, prepayments: ["review"] });
    const cards = await computePending({ db, accessToken: TOKEN, connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: true });
    __resetBankDoorForTests();
    const chat = (await callTool("get_pending_summary", {}, TOKEN, QB)) as { items: { count: number | null; link: string }[] };
    assert.deepEqual(chat.items.map((i) => [i.link, i.count]), cards.cards.map((c) => [c.href, c.count]));
  });

  it("a contributor's chat answer leaves out bank and month end", async () => {
    await seedBank();
    stubBackend({ role: "contributor", pageAccess: ["dashboard", "invoices", "expense-claims"] });
    const chat = (await callTool("get_pending_summary", {}, TOKEN, QB)) as { items: { what: string }[] };
    assert.deepEqual(chat.items.map((i) => i.what), ["Invoices to review", "Reimbursements waiting for your approval"]);
  });

  it("the Dashboard switch is on for every company (14 Dec) and off only for the company it's switched off for", async () => {
    assert.equal((await readFeatures(db, QB)).newDashboard, true);
    await setFeatures(db, { qbConnectionId: QB, userId: "u1", features: { newDashboard: false } });
    assert.equal((await readFeatures(db, QB)).newDashboard, false);
    assert.equal((await readFeatures(db, OTHER)).newDashboard, true);
  });

  it("speed: 2,000 bank lines and 1,000 invoices count in under a second (backend answering in 50 ms)", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({ date: `2026-${String((i % 11) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`, description: `MERCHANT ${i}`, amount: -((i % 500) + 1) }));
    await importCsv(db, { qbConnectionId: QB, userId: "u1", accountLabel: "Chequing", rows, currency: "CAD" });
    stubBackend({ invoices: 1000, pending: 120, delayMs: 50 });
    const t0 = performance.now();
    const summary = await computePending({ db, accessToken: TOKEN, connection: { id: QB, role: "owner", pageAccess: null }, bankFeedsOn: true });
    const ms = performance.now() - t0;
    assert.equal(summary.cards.find((c) => c.key === "bank")?.count, 2000);
    assert.equal(summary.cards.find((c) => c.key === "invoices")?.count, 120);
    assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
    console.log(`# speed: pending counts for 2,000 bank lines + 1,000 invoices in ${Math.round(ms)} ms`);
  });
});

// ── the chat box's live status (30 Nov, second round) ────────────────────

import { splitStepFrames } from "../lib/chatbot/confirmMarker";
import { STEP_LABEL, thinkingLabel } from "../components/v2/dashboard/chatSteps";
import { TOOL_NAMES } from "../lib/chatbot/tools";

describe("Chat box: what ScanTrix says while it works", () => {
  const frame = (tool: string) => `\u001eSAVETRIX_STEP:${tool}\u001e`;

  it("step frames never show in the answer, even when one arrives split across two chunks", async () => {
    const steps: string[] = [];
    const actions: { type?: string; payload?: unknown }[] = [];
    const whole = `${frame("get_pending_summary")}Pending today: 2 invoices.`;
    const cut = 12; // inside the frame
    const stream = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(whole.slice(0, cut))); c.enqueue(new TextEncoder().encode(whole.slice(cut))); c.close(); } }));
    await runChatTurn((a) => actions.push(a as never), { text: "q", history: [], extra: {}, post: async () => stream, onStep: (s) => steps.push(s) });
    const shown = actions.filter((a) => a.type === "chat/appendAssistantChunk").map((a) => (a.payload as { delta: string }).delta).join("");
    assert.equal(shown, "Pending today: 2 invoices.");
    assert.deepEqual(steps, ["get_pending_summary"]);
    assert.deepEqual(splitStepFrames(`a${frame("list_invoices")}b\u001eSAVETRIX_ST`), { text: "ab", step: "list_invoices" });
  });

  it("every chat tool has a plain status line; the words follow the real step", () => {
    for (const tool of TOOL_NAMES) assert.ok(STEP_LABEL[tool], `no status words for ${tool}`);
    assert.equal(thinkingLabel({ step: null, sinceStartMs: 0, sinceStepMs: null }), "Reading your question");
    assert.equal(thinkingLabel({ step: "list_invoices", sinceStartMs: 3000, sinceStepMs: 500 }), "Looking through your invoices");
    assert.equal(thinkingLabel({ step: "list_invoices", sinceStartMs: 6000, sinceStepMs: 3000 }), "Writing your answer");
    assert.equal(thinkingLabel({ step: null, sinceStartMs: 20_000, sinceStepMs: null }), "Still working, this one takes a little longer");
  });

  it("Stop ends the turn quietly, with no error", async () => {
    const actions: { type?: string; payload?: unknown }[] = [];
    const stopper = new AbortController();
    const turn = runChatTurn((a) => actions.push(a as never), {
      text: "q", history: [], extra: {}, signal: stopper.signal,
      post: (_body, signal) => new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
    });
    stopper.abort();
    await turn;
    assert.ok(!actions.some((a) => a.type === "chat/streamFailed"));
    assert.ok(actions.some((a) => a.type === "chat/streamCompleted"));
    assert.equal(actions.filter((a) => a.type === "chat/appendAssistantChunk").map((a) => (a.payload as { delta: string }).delta).join(""), "Stopped.");
  });
});

// ── using ScanTrix from an AI app (MCP) ───────────────────────────────────

import { MCP_SERVER_URL, agentSetupPrompt, claudeCodeCommand, claudeConnectorLink, codexCommand, connectPlaybook, cursorInstallLink, vscodeInstallLink } from "../lib/agentSetup";

describe("Use ScanTrix in your AI app", () => {
  it("the Cursor link installs exactly the ScanTrix MCP server", () => {
    const link = new URL(cursorInstallLink());
    assert.equal(link.protocol, "cursor:");
    assert.equal(link.searchParams.get("name"), "scantrix");
    assert.deepEqual(JSON.parse(Buffer.from(link.searchParams.get("config")!, "base64").toString("utf8")), { url: MCP_SERVER_URL });
  });

  it("the VS Code and Claude links carry exactly the ScanTrix server", () => {
    const vscode = new URL(vscodeInstallLink());
    assert.deepEqual(JSON.parse(vscode.searchParams.get("config")!), { type: "http", url: MCP_SERVER_URL });
    const claude = new URL(claudeConnectorLink());
    assert.equal(claude.hostname, "claude.ai");
    assert.equal(claude.searchParams.get("connectorUrl"), MCP_SERVER_URL);
    assert.equal(claude.searchParams.get("connectorName"), "ScanTrix");
  });

  it("the copied text names the server and how to add it, and carries no secret", () => {
    assert.ok(agentSetupPrompt().includes(codexCommand()));
    assert.ok(connectPlaybook().includes(agentSetupPrompt()), "the /connect.md page says the same as the copied text");
    const prompt = agentSetupPrompt();
    assert.ok(prompt.includes(MCP_SERVER_URL));
    assert.ok(prompt.includes(claudeCodeCommand()));
    assert.match(prompt, /Never ask for my password or a token/);
    assert.doesNotMatch(prompt, /Bearer |token=|api[_-]?key=|eyJ/i);
  });
});

// ── when the connection drops (30 Nov, after "Failed to fetch" on the preview) ──

import { CONFIRM_LOST_MESSAGE, OFFLINE_MESSAGE } from "../components/chatbot/chatTurn";

describe("Chat box: a dropped connection", () => {
  const failing = async () => {
    throw new TypeError("Failed to fetch");
  };

  it("says so in plain words, never the browser's 'Failed to fetch'", async () => {
    const actions: { type?: string; payload?: unknown }[] = [];
    const result = await runChatTurn((a) => actions.push(a as never), { text: "Add a team member", history: [], extra: {}, post: failing });
    assert.equal(result.failed, true);
    assert.equal(actions.find((a) => a.type === "chat/streamFailed")?.payload, OFFLINE_MESSAGE);
  });

  it("for a confirmation, warns that the change may already have gone through", async () => {
    const actions: { type?: string; payload?: unknown }[] = [];
    await runChatTurn((a) => actions.push(a as never), { text: "Yes, proceed.", history: [], extra: {}, post: failing, confirming: true });
    assert.equal(actions.find((a) => a.type === "chat/streamFailed")?.payload, CONFIRM_LOST_MESSAGE);
  });
});
