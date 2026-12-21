// Fixed assets on the web side: the schedule modal's field checks, the
// register's period label, account pickers from the API's tags, and the
// review screen's "Treat as fixed asset" default. The maths is the backend's.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { fixedAssetSwitchOn } from "../components/v2/invoices/FixedAssetFields";
import { accountOptionsFor, assetFieldsError, assetPeriodLabel } from "../components/v2/monthEnd/format";
import type { MonthEndAccountDto } from "../store/monthEnd/monthEndApi";

describe("asset fields", () => {
  it("takes a useful life of 1 to 120 whole months, or none yet", () => {
    assert.equal(assetFieldsError("", "0", 3600), "");
    assert.equal(assetFieldsError("1", "0", 3600), "");
    assert.equal(assetFieldsError("120", "0", 3600), "");
    assert.match(assetFieldsError("121", "0", 3600), /1 to 120/);
    assert.match(assetFieldsError("0", "0", 3600), /1 to 120/);
    assert.match(assetFieldsError("36.5", "0", 3600), /1 to 120/);
    assert.match(assetFieldsError("abc", "0", 3600), /1 to 120/);
  });

  it("keeps the salvage value at 0 or more and below the cost", () => {
    assert.equal(assetFieldsError("36", "600", 3600), "");
    assert.equal(assetFieldsError("36", "", 3600), "");
    assert.equal(assetFieldsError("36", "3599.99", 3600), "");
    assert.match(assetFieldsError("36", "3600", 3600), /less than the cost/);
    assert.match(assetFieldsError("36", "4000", 3600), /less than the cost/);
    assert.match(assetFieldsError("36", "-1", 3600), /0 or more/);
    assert.match(assetFieldsError("36", "1.234", 3600), /0 or more/);
  });
});

describe("asset period label", () => {
  it("shows the depreciation period, or that the life isn't set (no end date yet)", () => {
    assert.equal(assetPeriodLabel("2026-11-18", "2029-11-17"), "Nov 18, 2026 – Nov 17, 2029");
    assert.equal(assetPeriodLabel("2026-11-18", null), "Nov 18, 2026 – useful life not set");
  });
});

const account = (qbAccountId: string, uses: MonthEndAccountDto["uses"]): MonthEndAccountDto => ({ qbAccountId, name: qbAccountId, accountType: "x", accountSubType: null, uses });

describe("month-end account pickers", () => {
  const accounts = [account("equipment", ["fa_cost"]), account("accum", ["accum_dep"]), account("depreciation", ["expense", "dep_expense"])];

  it("lists the accounts tagged for the use, keeping a saved choice", () => {
    assert.deepEqual(accountOptionsFor(accounts, "accum_dep").map((o) => o.value), ["accum"]);
    assert.deepEqual(accountOptionsFor(accounts, "dep_expense").map((o) => o.value), ["depreciation"]);
    assert.deepEqual(accountOptionsFor(accounts, "accum_dep", ["equipment"]).map((o) => o.value), ["equipment", "accum"]);
  });
});

describe("treat as fixed asset (review screen)", () => {
  const base = { choice: null, stored: null, storedGlFaCost: false, glFaCost: false, detection: true };

  it("turns on for a fixed-asset (cost) GL, not for accumulated depreciation or expense", () => {
    assert.equal(fixedAssetSwitchOn({ ...base, glFaCost: true }), true);
    // An accumulated-depreciation account carries accum_dep, not fa_cost.
    assert.equal(fixedAssetSwitchOn({ ...base, glFaCost: false }), false);
  });

  it("goes back off when a non-asset GL is picked after a default-on", () => {
    assert.equal(fixedAssetSwitchOn({ ...base, stored: true, storedGlFaCost: true, glFaCost: false }), false);
  });

  it("keeps the user's off: this visit, and saved on an asset GL", () => {
    assert.equal(fixedAssetSwitchOn({ ...base, choice: false, glFaCost: true }), false);
    assert.equal(fixedAssetSwitchOn({ ...base, stored: false, storedGlFaCost: true, glFaCost: true }), false);
    // A saved false from an expense GL wasn't about assets — a new asset GL turns it on.
    assert.equal(fixedAssetSwitchOn({ ...base, stored: false, storedGlFaCost: false, glFaCost: true }), true);
    assert.equal(fixedAssetSwitchOn({ ...base, choice: true, glFaCost: false }), true);
  });

  it("doesn't default on when the company turned fixed-asset detection off", () => {
    assert.equal(fixedAssetSwitchOn({ ...base, glFaCost: true, detection: false }), false);
    assert.equal(fixedAssetSwitchOn({ ...base, stored: true, glFaCost: true, detection: false }), true);
    // Like the API: never turned on by the GL for a posted invoice or a mixed one.
    assert.equal(fixedAssetSwitchOn({ ...base, glFaCost: true, posted: true }), false);
    assert.equal(fixedAssetSwitchOn({ ...base, glFaCost: true, mixed: true }), false);
    assert.equal(fixedAssetSwitchOn({ ...base, stored: true, glFaCost: true, posted: true }), true);
  });
});
