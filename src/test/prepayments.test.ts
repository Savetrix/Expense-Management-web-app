// Prepayments on the web side: the review screen's service-period checks and
// the Month-End display helpers. The schedule maths itself is the backend's.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { PREPAYMENT_MIN_DAYS, prepaymentError, servicePeriodDays } from "../components/v2/invoices/PrepaymentFields";
import { dateLabel, periodCoveredLabel, rangeLabel } from "../components/v2/monthEnd/format";
import { patchOf } from "../components/v2/monthEnd/PrepaymentScheduleModal";
import type { PrepaymentDto } from "../store/monthEnd/monthEndApi";

describe("service period", () => {
  it("counts days inclusively and refuses backwards or unreadable periods", () => {
    assert.equal(servicePeriodDays("2026-11-13", "2027-11-12"), 365);
    assert.equal(servicePeriodDays("2027-01-01", "2027-01-31"), 31);
    assert.equal(servicePeriodDays("2027-02-01", "2027-01-31"), null);
    assert.equal(servicePeriodDays("2027-02-30", "2027-03-31"), null);
    assert.equal(servicePeriodDays("", "2027-03-31"), null);
  });

  it("uses the backend's rule: 30+ days and into another month", () => {
    assert.equal(PREPAYMENT_MIN_DAYS, 30);
    assert.equal(prepaymentError(true, "2026-11-15", "2026-12-14"), ""); // 30 days, two months
    assert.match(prepaymentError(true, "2027-02-15", "2027-03-14"), /under 30 days/); // 28 days
    assert.match(prepaymentError(true, "2027-01-01", "2027-01-31"), /one calendar month/); // 31 days, one month
  });

  it("only blocks posting when the invoice is a prepayment without a usable period", () => {
    assert.equal(prepaymentError(false, "", ""), "");
    assert.match(prepaymentError(true, "", "2027-01-01"), /start and end/);
    assert.match(prepaymentError(true, "2027-02-01", "2027-01-01"), /ends before/);
    assert.equal(prepaymentError(true, "2026-11-13", "2027-11-12"), "");
    // Same rule as the backend (PERIOD_TOO_SHORT).
    assert.match(prepaymentError(true, "2027-01-01", "2027-01-31"), /isn't a prepayment/);
  });
});

describe("month-end labels", () => {
  it("formats dates in UTC so the day never shifts", () => {
    assert.equal(dateLabel("2026-11-13"), "Nov 13, 2026");
    assert.equal(dateLabel(null), "—");
    assert.equal(rangeLabel("2026-11-13", "2027-11-12"), "Nov 13, 2026 – Nov 12, 2027");
  });

  it("names a whole month by its month, a part month by its days", () => {
    assert.equal(periodCoveredLabel("2026-12-01", "2026-12-31", 31), "Dec 2026");
    assert.equal(periodCoveredLabel("2026-11-13", "2026-11-30", 18), "13–30 Nov 2026 (18 days)");
    assert.equal(periodCoveredLabel("2027-11-01", "2027-11-12", 12), "1–12 Nov 2027 (12 days)");
  });
});

describe("schedule editor patch", () => {
  it("patchOf sends a typed release equal to the shown one when releases need review (R-11)", () => {
    const base = { kind: "prepayment", startDate: "2026-12-01", endDate: "2027-11-30", releaseFrom: null, pnlAccountId: null, entries: [{ seq: 2, amount: 45 }] };
    const d = { startDate: "2026-12-01", endDate: "2027-11-30", releaseFrom: "", pnlAccountId: "", balanceAccountId: "", assetName: "", life: "", salvage: "0", amounts: { 2: "45.00" } };
    assert.deepEqual(patchOf({ ...base, releasesNeedReview: true } as unknown as PrepaymentDto, d), { amounts: [{ seq: 2, amount: 45 }] });
    assert.deepEqual(patchOf({ ...base, releasesNeedReview: false } as unknown as PrepaymentDto, d), {});
  });
});
