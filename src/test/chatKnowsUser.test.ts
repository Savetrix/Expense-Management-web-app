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
                { userId: { _id: ME, firstName: "Priya", lastName: "Shah", email: "priya@example.com" }, role: "accountant" },
                { userId: null, invitedEmail: "new@example.com", role: "contributor" },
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
    assert.deepEqual(me.plan, { name: "Standard", status: "active", trialEndsAt: null });
    assert.ok(!JSON.stringify(me).includes(ME), "no user id goes to the model");
  });

  it("the plan failing doesn't hide the rest of the profile", async () => {
    const get = (axios as unknown as { get: (p: string) => Promise<unknown> }).get;
    (axios as unknown as Record<string, unknown>).get = async (path: string) => (path === "/subscription" ? Promise.reject(new Error("down")) : get(path));
    const me = (await callTool("get_my_profile", {}, TOKEN, QB)) as Record<string, unknown>;
    assert.equal(me.name, "Priya Shah");
    assert.equal(me.plan, null);
  });

  it("the team list: owner first, invited people marked as invited, no ids", async () => {
    const team = (await callTool("list_team_members", {}, TOKEN, QB)) as { count: number; members: Record<string, unknown>[] };
    assert.equal(team.count, 3);
    assert.deepEqual(team.members.map((m) => [m.name, m.role, m.status]), [
      ["Saurabh K", "owner", "active"],
      ["Priya Shah", "accountant", "active"],
      [null, "contributor", "invited"],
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
