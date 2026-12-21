// 30 Nov (chat brief): the chat knows who it is talking to ("What is my
// name?"), can list the team, and the Dashboard shows different example
// questions on each visit — each one something the chat can really do.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import axios from "axios";

import { SUGGESTIONS, WHAT_CAN_YOU_DO, pickSuggestions, shuffled } from "../components/v2/dashboard/chatSuggestions";
import { STEP_LABEL } from "../components/v2/dashboard/chatSteps";
import { __resetBankDoorForTests } from "../lib/bankFeeds/door";
import type { PendingCard } from "../lib/dashboard/cards";
import { TOOL_NAMES, callTool } from "../lib/chatbot/tools";
import { chatToolSchemas } from "../lib/chatbot/toolSchemas";

const ME = "user-me";
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME })).toString("base64url")}.s`;
const QB = "qb-me";

describe("Chat: knows the signed-in person and the team", () => {
  const realFetch = globalThis.fetch;
  const realGet = axios.get;
  let gets: string[] = [];
  beforeEach(() => {
    __resetBankDoorForTests();
    gets = [];
    // The role check (door.ts) reads the person's companies with fetch.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith("/qb-connections")) {
        return new Response(JSON.stringify({ success: true, data: { connections: [{ _id: QB, name: "Sandbox Co", status: "active", role: "accountant" }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    (axios as unknown as Record<string, unknown>).get = async (path: string) => {
      gets.push(path);
      if (path.endsWith(`/qb-connections/${QB}/members`)) {
        return {
          data: {
            data: {
              owner: { userId: { _id: "user-owner", firstName: "Saurabh", lastName: "K", email: "owner@example.com" } },
              members: [
                { userId: { _id: ME, firstName: "Priya", lastName: "Shah", email: "priya@example.com" }, role: "accountant", inviteStatus: "accepted" },
                { userId: null, invitedEmail: "new@example.com", role: "contributor", inviteStatus: "pending" },
                { userId: { _id: "user-has-account", firstName: "Raj", email: "raj@example.com" }, role: "accountant", inviteStatus: "pending" },
                { userId: { _id: "svc", email: "forwarding@invoice.scantrix.ai" }, role: "contributor", inviteStatus: "accepted", isForwardingService: true },
              ],
            },
          },
        };
      }
      if (path === "/subscription") return { data: { data: { planName: "Standard", status: "active", trialEndsAt: null } } };
      throw new Error(`unexpected GET ${path}`);
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    (axios as unknown as Record<string, unknown>).get = realGet;
  });

  it("\"What is my name?\": name, email, role on this company and plan, with no ids", async () => {
    const me = (await callTool("get_my_profile", {}, TOKEN, QB)) as Record<string, unknown>;
    assert.equal(me.name, "Priya Shah");
    assert.equal(me.email, "priya@example.com");
    assert.equal(me.company, "Sandbox Co");
    assert.equal(me.roleOnThisCompany, "accountant");
    assert.deepEqual(me.plan, { name: "Standard", status: "active" }, "a paid plan shows no trial date (21 Dec)");
    assert.ok(!JSON.stringify(me).includes(ME), "no user id goes to the model");
  });

  it("the plan failing doesn't hide the rest of the profile", async () => {
    const get = (axios as unknown as { get: (p: string) => Promise<unknown> }).get;
    (axios as unknown as Record<string, unknown>).get = async (path: string) => (path === "/subscription" ? Promise.reject(new Error("down")) : get(path));
    const me = (await callTool("get_my_profile", {}, TOKEN, QB)) as Record<string, unknown>;
    assert.equal(me.name, "Priya Shah");
    assert.equal(me.plan, null);
  });

  it("the team list: owner first, pending invites marked invited (even with an account), no service account, no ids", async () => {
    const team = (await callTool("list_team_members", {}, TOKEN, QB)) as { count: number; members: Record<string, unknown>[] };
    assert.equal(team.count, 4);
    assert.deepEqual(team.members.map((m) => [m.name, m.role, m.status]), [
      ["Saurabh K", "owner", "active"],
      ["Priya Shah", "accountant", "active"],
      [null, "contributor", "invited"],
      ["Raj", "accountant", "invited"],
    ]);
    assert.ok(!JSON.stringify(team).includes("user-owner"));
  });

  it("both new tools are offered to the model and have a step label", () => {
    const offered = chatToolSchemas.map((t) => t.function.name);
    for (const name of ["get_my_profile", "list_team_members"]) {
      assert.ok((TOOL_NAMES as readonly string[]).includes(name), name);
      assert.ok(offered.includes(name), name);
      assert.ok(STEP_LABEL[name], name);
    }
  });
});

describe("Dashboard: different example questions on each visit", () => {
  const card = (key: PendingCard["key"], count: number | null): PendingCard => ({ key, count, error: null, href: "/", items: [] });
  const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

  it("three questions plus \"What can you do?\" is shown by the box; never the same one twice", () => {
    for (let seed = 1; seed < 50; seed += 1) {
      const picks = pickSuggestions(shuffled(SUGGESTIONS, seeded(seed)), null);
      assert.equal(picks.length, 3);
      assert.equal(new Set(picks.map((p) => p.text)).size, 3);
      assert.ok(!picks.some((p) => p.text === WHAT_CAN_YOU_DO.text));
    }
  });

  it("visits get different questions", () => {
    const sets = new Set(Array.from({ length: 20 }, (_, i) => pickSuggestions(shuffled(SUGGESTIONS, seeded(i + 1)), null).map((p) => p.text).join("|")));
    assert.ok(sets.size > 5, `only ${sets.size} different sets in 20 visits`);
  });

  it("the first one fits what is waiting now; with nothing waiting it asks what's pending", () => {
    const order = shuffled(SUGGESTIONS, seeded(7));
    assert.equal(pickSuggestions(order, [card("invoices", 0), card("bank", 82)])[0].text, "Which bank lines are waiting to be posted?");
    assert.equal(pickSuggestions(order, [card("invoices", 6)])[0].text, "Which 6 invoices need my review?");
    assert.equal(pickSuggestions(order, [card("invoices", 0)])[0].text, "What's pending today?");
    assert.equal(pickSuggestions(order, null)[0].text, "What's pending today?");
  });
});

// ── review fixes (1 Dec) ─────────────────────────────────────────────────

import { auditDetail } from "../lib/chatbot/audit";
import { toGLAccountChatContext } from "../lib/chatbot/context";
import { translateInvoiceReason } from "../lib/invoiceDisplay";
import type { GLAccount } from "../store/quickBooks/quickBooksSlice";

describe("Chat: review fixes", () => {
  const realGet = axios.get;
  const realPost = axios.post;
  const realFetch = globalThis.fetch;
  afterEach(() => {
    (axios as unknown as Record<string, unknown>).get = realGet;
    (axios as unknown as Record<string, unknown>).post = realPost;
    globalThis.fetch = realFetch;
  });

  it("GL accounts go to the model with the accounting software's id (what invoices, vendors and bank lines store)", () => {
    const ctx = toGLAccountChatContext({ _id: "mongo-1", qbAccountId: "84", name: "Travel", accountType: "Expense", accountSubType: "Travel" } as GLAccount);
    assert.equal(ctx.id, "84");
  });

  it("list_gl_accounts finds the account the person names, in a long chart", async () => {
    const accounts = Array.from({ length: 150 }, (_, i) => ({ _id: `m${i}`, qbAccountId: `${i}`, name: i === 140 ? "Travel - Local" : `Account ${i}`, accountType: "Expense", accountSubType: "" }));
    (axios as unknown as Record<string, unknown>).get = async () => ({ data: { data: { accounts } } });
    const found = (await callTool("list_gl_accounts", { search: "travel" }, TOKEN, QB)) as { accounts: { id: string; name: string }[]; totalMatched: number };
    assert.deepEqual(found.accounts.map((a) => [a.id, a.name]), [["140", "Travel - Local"]]);
  });

  it("list_invoices filters by status itself (the backend ignores it) and counts an invoice on two pages once", async () => {
    const page = (n: number) => ({
      data: {
        data: {
          invoices: n === 1 ? [{ _id: "a", postedStatus: "failed" }, { _id: "b", postedStatus: "auto" }] : [{ _id: "a", postedStatus: "failed" }, { _id: "c", postedStatus: "failed" }],
          pagination: { totalPages: 2 },
        },
      },
    });
    (axios as unknown as Record<string, unknown>).get = async (_path: string, opts: { params?: { page?: number } }) => page(opts.params?.page ?? 1);
    const out = (await callTool("list_invoices", { status: "failed" }, TOKEN, QB)) as { invoices: unknown[]; totalMatched: number };
    assert.equal(out.totalMatched, 2);
  });

  it("a contributor invited from the chat gets the Team screen's default pages, not every page", async () => {
    __resetBankDoorForTests();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, data: { connections: [{ _id: QB, name: "Sandbox Co", status: "active", role: "owner" }] } }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    (axios as unknown as Record<string, unknown>).post = async (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body });
      return { data: { data: {} } };
    };
    const { inviteTeamMember } = await import("../lib/chatbot/tools");
    await inviteTeamMember(TOKEN, QB, { name: "Bob", email: "bob@example.com", role: "contributor" } as Parameters<typeof inviteTeamMember>[2]);
    assert.deepEqual(posts[0].body.pageAccess, ["dashboard", "invoices", "expense-claims"]);
  });

  it("the change log says which reimbursement or person a change was about", () => {
    assert.deepEqual(auditDetail("approve_reimbursement", { kind: "claim", id: "c77", expectedTotal: 240, confirm: true }), { via: "Claude", channel: "chat", tool: "approve_reimbursement", kind: "claim", id: "c77" });
    assert.deepEqual(auditDetail("remove_team_member", { email: "acc@example.com", confirm: true }), { via: "Claude", channel: "chat", tool: "remove_team_member", email: "acc@example.com" });
  });

  it("a reason that only contains a number like 500 stays readable", () => {
    assert.equal(translateInvoiceReason("Total 500.00 doesn't match the lines")?.message, "Total 500.00 doesn't match the lines");
    assert.equal(translateInvoiceReason("Duplicate of #401")?.message, "Duplicate of #401");
    assert.notEqual(translateInvoiceReason("Request failed with status code 503")?.message, "Request failed with status code 503");
  });
});
