// selectConnectedAccounts decides, for the Team / Vendors / GL pages, whether
// there is a company to work in — it must agree with the header's company
// switcher, or a page can say "pick one from the switcher" while the
// switcher has nothing to pick (or open a company that was disconnected).
//
// Run with: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { selectActiveConnection, selectConnectedAccounts } from "../store/quickBooks/quickBooksSlice";

const stateWith = (connections: { _id: string; status?: string }[]) =>
  ({ quickBooks: { connections } }) as unknown as Parameters<typeof selectConnectedAccounts>[0];

describe("selectConnectedAccounts", () => {
  it("drops disconnected companies, keeps ones that only need a reconnect", () => {
    const state = stateWith([
      { _id: "a", status: "active" },
      { _id: "b", status: "disconnected" },
      { _id: "c", status: "reconnect_required" },
      { _id: "d" }, // older rows without a status
    ]);
    assert.deepEqual(
      selectConnectedAccounts(state).map((c: { _id: string }) => c._id),
      ["a", "c", "d"],
    );
  });

  it("a user whose only company was disconnected has none — so the page offers to connect one", () => {
    assert.equal(selectConnectedAccounts(stateWith([{ _id: "old", status: "disconnected" }])).length, 0);
  });

  it("returns the same array while the connection list is unchanged", () => {
    const state = stateWith([{ _id: "a", status: "active" }]);
    assert.equal(selectConnectedAccounts(state), selectConnectedAccounts(state));
  });
});

// L-39: pages pick the active company the way the header switcher does, from connected companies only.
const activeStateWith = (connections: { _id: string; status?: string }[], qbConnectionId = "") =>
  ({ quickBooks: { connections, qbConnectionId } }) as unknown as Parameters<typeof selectActiveConnection>[0];

describe("selectActiveConnection", () => {
  it("a user whose only company is disconnected has no active company", () => {
    assert.equal(selectActiveConnection(activeStateWith([{ _id: "old", status: "disconnected" }])), undefined);
  });

  it("one connected and one disconnected, nothing picked: the connected one", () => {
    const state = activeStateWith([
      { _id: "old", status: "disconnected" },
      { _id: "a", status: "active" },
    ]);
    assert.equal(selectActiveConnection(state)?._id, "a");
  });

  it("two connected: the one picked in the switcher", () => {
    const state = activeStateWith(
      [
        { _id: "a", status: "active" },
        { _id: "b", status: "active" },
      ],
      "b",
    );
    assert.equal(selectActiveConnection(state)?._id, "b");
  });

  it("two connected, the pick points at a disconnected company: none", () => {
    const state = activeStateWith(
      [
        { _id: "a", status: "active" },
        { _id: "b", status: "active" },
        { _id: "old", status: "disconnected" },
      ],
      "old",
    );
    assert.equal(selectActiveConnection(state), undefined);
  });

  it("returns the same object for the same state", () => {
    const state = activeStateWith([{ _id: "a", status: "active" }]);
    assert.equal(selectActiveConnection(state), selectActiveConnection(state));
  });
});
