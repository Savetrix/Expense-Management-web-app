// The comparison pages cite other companies' pages with footnotes only: the
// text itself never links away, and every footnote has an entry in "Sources".
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMPARISONS, plainText, sourcesOf } from "../content/compare";

describe("comparison page sources", () => {
  for (const c of COMPARISONS) {
    it(`/compare/${c.slug} links out from its Sources list only`, () => {
      assert.doesNotMatch(JSON.stringify(c), /\]\(https?:/);
    });

    it(`/compare/${c.slug} cites known sources, each listed once`, () => {
      // sourcesOf throws on a key that isn't in SOURCES.
      const urls = sourcesOf(c).map((source) => source.url);
      assert.ok(urls.length > 0);
      assert.equal(new Set(urls).size, urls.length);
    });

    it(`/compare/${c.slug} keeps footnotes out of its structured data`, () => {
      for (const f of c.faqs.items) assert.doesNotMatch(plainText(f.answer), /\[\^/);
    });
  }
});
