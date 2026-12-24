// Every web route refuses to be framed by another site (L-34).
//
// Run with: npm test
import assert from "node:assert/strict";
import { it } from "node:test";
import nextConfig from "../../next.config";

it("every route sends X-Frame-Options DENY and frame-ancestors 'none'", async () => {
  const rules = await nextConfig.headers!();
  const rule = rules.find((r) => r.source === "/:path*");
  assert.ok(rule, "no /:path* header rule");
  const get = (key: string) => rule.headers.find((h) => h.key === key)?.value;
  assert.equal(get("X-Frame-Options"), "DENY");
  assert.match(get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
});
