// The Suggested matches box (28 Dec): "Match" on every row, a tick box per row,
// and rows that can't be matched yet are neither ticked nor counted.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SuggestedMatches } from "../components/v2/bankTransactions/SuggestedMatches";
import type { Lookups } from "../components/v2/bankTransactions/coding";
import type { StrongSuggestion } from "../components/v2/bankTransactions/matching";

const suggestion = (id: string, invoice: Partial<StrongSuggestion["invoice"]>, amount = -10.59) =>
  ({
    txn: { id, date: "2026-12-04", description: "MAKE.COM", accountName: "Wise USD ••8281", amount, status: "review" },
    invoice: { id: `inv-${id}`, vendor: "Celonis Inc.", number: id, date: "2026-12-04", total: Math.abs(amount), ...invoice },
  }) as unknown as StrongSuggestion;

const html = (over: Partial<Parameters<typeof SuggestedMatches>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(SuggestedMatches, {
      suggestions: [suggestion("posted", { billId: "501" }), suggestion("toPost", {}), suggestion("waiting", {}), suggestion("moneyIn", { kind: "invoice", billId: "701" }, 2520)],
      lookups: { glById: new Map(), taxById: new Map() } as unknown as Lookups,
      providerName: "QuickBooks",
      sends: true,
      onMatch: () => {},
      onDismiss: () => {},
      onOpen: () => {},
      postsBills: true,
      billWaiting: (id: string) => (id === "inv-waiting" ? "Its vendor isn't confirmed yet." : null),
      busyIds: new Set<string>(),
      errors: new Map<string, string>(),
      ...over,
    }),
  );
const count = (text: string, part: string) => text.split(part).length - 1;

describe("Suggested matches", () => {
  it("says Match, never Pay or Record payment", () => {
    const shown = html();
    assert.doesNotMatch(shown.replace(/title="[^"]*"/g, ""), /Pay bill|Pay all|Record payment|&amp; pay/);
    assert.match(shown, /Post bill &amp; match/);
    assert.match(shown, /Match records the payment on that bill or invoice in QuickBooks straight away/);
  });
  it("a bill waiting in ScanTrix has no tick and isn't counted", () => {
    const shown = html();
    assert.match(shown, /Suggested matches \(4\)/);
    assert.match(shown, /Match all 3/);
    assert.match(shown, /Bill waiting in ScanTrix/);
    assert.equal(count(shown, 'type="checkbox"'), 5, "one per row and select all");
    assert.equal(count(shown, "<input type=\"checkbox\" disabled"), 1);
  });
  it("nothing on top when no row can be matched yet", () => {
    assert.doesNotMatch(html({ billWaiting: () => "Its total is missing.", suggestions: [suggestion("a", {})] }), /Match all/);
  });
  it("lines being matched are off, and a failed one says why", () => {
    const shown = html({ busyIds: new Set(["posted"]), errors: new Map([["toPost", "The bill is already posted."]]) });
    assert.match(shown, /Not matched: (<!-- -->)?The bill is already posted\./);
    assert.match(shown, /<button[^>]*disabled=""[^>]*>Match all (<!-- -->)?2|Match all 2/);
  });
});
