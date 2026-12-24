// Cross-tab session sync: which localStorage changes mean this tab's user is gone.
//
// Run with: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sessionOwnerChanged, storedUserId } from "../lib/sessionSync";

const userJson = (id: string) => JSON.stringify({ data: { user: { _id: id }, accessToken: "t" } });

describe("sessionOwnerChanged", () => {
  it("ignores a token refresh in another tab", () => {
    assert.equal(sessionOwnerChanged("accessToken", null, "u1"), false);
  });
  it("ignores a same-user rewrite (token sync, profile save)", () => {
    assert.equal(sessionOwnerChanged("user", userJson("u1"), "u1"), false);
  });
  it("fires when another tab signs in as someone else", () => {
    assert.equal(sessionOwnerChanged("user", userJson("u2"), "u1"), true);
  });
  it("fires when another tab signs out", () => {
    assert.equal(sessionOwnerChanged("user", null, "u1"), true);
  });
  it("fires on localStorage.clear() only if this tab had a user", () => {
    assert.equal(sessionOwnerChanged(null, null, "u1"), true);
    assert.equal(sessionOwnerChanged(null, null, null), false);
  });
  it("reads a non-JSON value as no user", () => {
    assert.equal(storedUserId("not json"), null);
  });
});
