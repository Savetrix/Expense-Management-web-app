// The Meta Pixel sends the full page address to Facebook, so it may only run on
// public pages whose address holds nothing but campaign values.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canSendToMeta } from "../lib/tracking";

const at = (path: string) => `https://example.com${path}`;

describe("canSendToMeta", () => {
  it("allows public pages, with or without campaign values", () => {
    for (const path of ["/", "/login", "/register", "/blog/a-post", "/faq#pricing", "/demo?utm_source=fb&utm_id=1&fbclid=abc"])
      assert.equal(canSendToMeta(at(path), ""), true, path);
  });

  it("refuses signed-in pages", () => {
    for (const path of ["/dashboard", "/invoices/123", "/login/microsoft-callback"])
      assert.equal(canSendToMeta(at(path), ""), false, path);
  });

  it("refuses private or unknown values in the address", () => {
    for (const path of [
      "/register?inviteToken=abc",
      "/register?utm_source=fb&inviteToken=abc",
      "/register/verify-otp?email=a%40b.com",
      "/?token=abc",
      "/?somethingNew=1",
      "/?utm_content=a%40b.com",
      "/#access_token=abc",
      "/#a%40b.com",
    ])
      assert.equal(canSendToMeta(at(path), ""), false, path);
  });

  it("refuses when the previous address was one of ours and private", () => {
    assert.equal(canSendToMeta(at("/blog"), at("/register?inviteToken=abc")), false);
    assert.equal(canSendToMeta(at("/login"), at("/invoices/123")), false);
    assert.equal(canSendToMeta(at("/blog"), at("/faq")), true);
    assert.equal(canSendToMeta(at("/blog"), "https://www.google.com/"), true);
  });

  it("refuses an address it cannot read", () => {
    assert.equal(canSendToMeta("not a url", ""), false);
  });
});
