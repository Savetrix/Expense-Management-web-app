// RM-12 (R-15): a Google/Apple/Microsoft-only user adds a password from the
// Account page. set-password signs out every other session and returns fresh
// tokens, so the thunk must swap them in and mark the user as having a password.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import api from "../lib/api";
import { setAccountPassword } from "../store/auth/authApi";

const realPost = api.post;

afterEach(() => {
  api.post = realPost;
});

describe("setAccountPassword", () => {
  it("posts the password and replaces the stored tokens", async () => {
    const calls: unknown[][] = [];
    api.post = (async (...args: unknown[]) => {
      calls.push(args);
      return { data: { data: { accessToken: "A2", refreshToken: "R2" } } };
    }) as typeof api.post;

    const state = { auth: { user: { data: { accessToken: "A1", refreshToken: "R1", user: { _id: "u1", hasPassword: false } } } } };
    const action = await setAccountPassword({ password: "secret1" })((a: unknown) => a, () => state as never, undefined);

    assert.deepEqual(calls, [["/auth/set-password", { password: "secret1" }]]);
    assert.equal(action.type, setAccountPassword.fulfilled.type);
    assert.deepEqual((action.payload as { data: unknown }).data, {
      accessToken: "A2",
      refreshToken: "R2",
      user: { _id: "u1", hasPassword: true },
    });
  });

  it("rejects with the API's message", async () => {
    api.post = (async () => {
      throw { response: { data: { message: "A password is already set. Use change password instead." } } };
    }) as typeof api.post;

    const state = { auth: { user: { data: { user: { _id: "u1", hasPassword: false } } } } };
    const action = await setAccountPassword({ password: "secret1" })((a: unknown) => a, () => state as never, undefined);

    assert.equal(action.type, setAccountPassword.rejected.type);
    assert.equal(action.payload, "A password is already set. Use change password instead.");
  });
});
