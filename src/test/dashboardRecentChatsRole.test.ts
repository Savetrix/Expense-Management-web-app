// F-2 (deep eval R1, regression of M-35): contributors have no chat, so the
// Dashboard shows them no "Recent chats" card either (and so never mounts the
// component whose effect fetches their chat history). Owners still see it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { Provider } from "react-redux";

import { DashboardHome } from "../components/v2/dashboard/DashboardHome";
import { store } from "../store";
import { getMyQBConnections } from "../store/quickBooks/quickBooksApi";

function renderAs(role: string): string {
  // One company: the slice selects it, as after a real GET /connections.
  store.dispatch({ type: getMyQBConnections.fulfilled.type, payload: { data: { connections: [{ _id: "qb-f2", name: "F2 Co", role }] } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return renderToString(createElement(AppRouterContext.Provider, { value: router as never }, createElement(Provider, { store, children: createElement(DashboardHome) })));
}

describe("Dashboard Recent chats follows the chat's role gate", () => {
  it("a contributor sees neither the chat box nor Recent chats", () => {
    const html = renderAs("contributor");
    assert.ok(!html.includes("Recent chats"), "Recent chats rendered for a contributor");
    assert.ok(!html.includes('id="recent-chats"'));
    assert.ok(!html.includes('id="dashboard-chat"'));
  });

  it("an owner still sees both", () => {
    const html = renderAs("owner");
    assert.ok(html.includes("Recent chats"));
    assert.ok(html.includes('id="dashboard-chat"'));
  });
});
