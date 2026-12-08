// Accepting a team invite after Google/Microsoft/password sign-in (M-39).
//
// Run with: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { acceptInviteAfterSignIn, INVITE_ACCEPT_FALLBACK } from "../lib/inviteAfterSignIn";

function fakes(stored: string | null, result: { ok: boolean; message?: string } = { ok: true }) {
  const calls = { accepted: [] as string[], cleared: 0 };
  return {
    calls,
    readStoredToken: async () => stored,
    clearStoredToken: async () => {
      calls.cleared++;
    },
    accept: async (token: string) => {
      calls.accepted.push(token);
      return result;
    },
  };
}

describe("acceptInviteAfterSignIn", () => {
  it("prefers the URL token and still clears the stored one", async () => {
    const f = fakes("stored-tok");
    const out = await acceptInviteAfterSignIn({ urlToken: "url-tok", ...f });
    assert.deepEqual(f.calls.accepted, ["url-tok"]);
    assert.equal(f.calls.cleared, 1);
    assert.deepEqual(out, { attempted: true, ok: true });
  });

  it("uses the stored token when there's no URL token, and clears it", async () => {
    const f = fakes("stored-tok");
    const out = await acceptInviteAfterSignIn({ ...f });
    assert.deepEqual(f.calls.accepted, ["stored-tok"]);
    assert.equal(f.calls.cleared, 1);
    assert.deepEqual(out, { attempted: true, ok: true });
  });

  it("does nothing for a blank URL token with nothing stored", async () => {
    const f = fakes(null);
    const out = await acceptInviteAfterSignIn({ urlToken: "   ", ...f });
    assert.deepEqual(f.calls.accepted, []);
    assert.equal(f.calls.cleared, 0);
    assert.deepEqual(out, { attempted: false, ok: true });
  });

  it("returns the accept failure message, or the fallback without one", async () => {
    const withMsg = await acceptInviteAfterSignIn({ urlToken: "t", ...fakes(null, { ok: false, message: "Invite expired" }) });
    assert.deepEqual(withMsg, { attempted: true, ok: false, message: "Invite expired" });
    const without = await acceptInviteAfterSignIn({ urlToken: "t", ...fakes(null, { ok: false }) });
    assert.deepEqual(without, { attempted: true, ok: false, message: INVITE_ACCEPT_FALLBACK });
  });
});
