// Accruals on the web side: the form's default dates and field checks, the
// tab's "Needs attention" strip and status counts, and the actual / variance
// labels. Status, flag, candidates and needsAttention are the backend's.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  accountOptionsFor,
  accrualActualLabel,
  accrualAttention,
  accrualCounts,
  accrualFieldsError,
  defaultAccrualDates,
  varianceLabel,
} from "../components/v2/monthEnd/format";
import type { MonthEndAccountDto, PrepaymentDto } from "../store/monthEnd/monthEndApi";

const accrual = (over: Partial<PrepaymentDto>): PrepaymentDto =>
  ({
    _id: "a1",
    kind: "accrual",
    currency: null,
    description: "Legal work",
    vendorName: "Legal Co",
    estimate: 2500,
    accrualDate: "2026-11-30",
    reversalDate: "2026-12-01",
    accrualStatus: "open",
    flagged: false,
    needsAttention: false,
    matches: [],
    actual: 0,
    variance: null,
    candidates: [],
    ...over,
  }) as PrepaymentDto;

describe("default accrual dates (backend's defaultAccrualDates)", () => {
  it("uses the previous month-end up to the 10th, else this month's; reversal the next day", () => {
    assert.deepEqual(defaultAccrualDates("2026-12-03"), { accrualDate: "2026-11-30", reversalDate: "2026-12-01" });
    assert.deepEqual(defaultAccrualDates("2026-12-10"), { accrualDate: "2026-11-30", reversalDate: "2026-12-01" });
    assert.deepEqual(defaultAccrualDates("2026-12-11"), { accrualDate: "2026-12-31", reversalDate: "2027-01-01" });
    assert.deepEqual(defaultAccrualDates("2027-01-05"), { accrualDate: "2026-12-31", reversalDate: "2027-01-01" });
    assert.deepEqual(defaultAccrualDates("2028-02-15"), { accrualDate: "2028-02-29", reversalDate: "2028-03-01" });
  });
});

describe("accrual fields", () => {
  it("needs an estimate over 0 with up to 2 decimals", () => {
    assert.equal(accrualFieldsError("2500", "2026-11-30", "2026-12-01"), "");
    assert.equal(accrualFieldsError("0.01", "2026-11-30", "2026-12-01"), "");
    assert.match(accrualFieldsError("0", "2026-11-30", "2026-12-01"), /more than 0/);
    assert.match(accrualFieldsError("1.234", "2026-11-30", "2026-12-01"), /2 decimals/);
    assert.match(accrualFieldsError("", "2026-11-30", "2026-12-01"), /more than 0/);
  });

  it("needs a reversal in a later month", () => {
    assert.match(accrualFieldsError("10", "2026-11-30", "2026-11-30"), /later month/);
    assert.match(accrualFieldsError("10", "2026-11-01", "2026-11-30"), /later month/);
    assert.equal(accrualFieldsError("10", "2026-12-31", "2027-01-01"), "");
    assert.match(accrualFieldsError("10", "", "2026-12-01"), /dates/);
  });
});

describe("needs-attention strip", () => {
  const list = [
    accrual({ _id: "flag", accrualStatus: "reversed", flagged: true, needsAttention: true, accrualDate: "2026-10-31", reversalDate: "2026-11-01" }),
    accrual({
      _id: "sugg",
      needsAttention: true,
      candidates: [
        { invoiceId: "i1", invoiceNumber: "INV-1", invoiceDate: "2026-12-02", amount: 900, suggested: false },
        { invoiceId: "i2", invoiceNumber: "INV-2", invoiceDate: "2026-12-04", amount: 2700, suggested: true },
      ],
    }),
    accrual({ _id: "draft", accrualStatus: "draft", needsAttention: true, estimate: 100 }),
    accrual({ _id: "open", estimate: 1000.1 }),
    // A reversed one not flagged yet (reversal month not over) was still in the books at 30 Nov.
    accrual({ _id: "rev", accrualStatus: "reversed", estimate: 200.2 }),
    accrual({ _id: "next", accrualDate: "2026-12-31", reversalDate: "2027-01-01" }),
    accrual({ _id: "arch", accrualStatus: "archived" }),
    accrual({ _id: "nosugg", candidates: [{ invoiceId: "i3", invoiceNumber: null, invoiceDate: null, amount: 5, suggested: false }] }),
  ];
  const a = accrualAttention(list, "2026-12-03");

  it("lists flagged, the best suggested bill and drafts", () => {
    assert.deepEqual(a.flagged.map((x) => x._id), ["flag"]);
    assert.deepEqual(a.suggested.map((s) => [s.accrual._id, s.candidate.invoiceId]), [["sugg", "i2"]]);
    assert.deepEqual(a.drafts.map((x) => x._id), ["draft"]);
  });

  it("adds an open-at-month-end line that the tab count leaves out", () => {
    assert.equal(a.open.monthEnd, "2026-11-30");
    // sugg, open, rev, nosugg — not the draft, archived, flagged (reversed 1 Nov) or December one.
    assert.equal(a.open.count, 4);
    assert.equal(a.open.total, 6200.3);
  });

  it("counts what the backend says needs attention", () => {
    assert.equal(a.count, 3);
  });
});

describe("open at month-end", () => {
  it("counts accruals in the books at the closing month-end and totals them in cents", () => {
    const a = accrualAttention(
      [
        accrual({ _id: "1", estimate: 1000.1 }),
        accrual({ _id: "2", accrualStatus: "reversed", estimate: 200.2 }),
        accrual({ _id: "3", accrualStatus: "draft" }),
        accrual({ _id: "4", accrualDate: "2026-12-31", reversalDate: "2027-01-01" }),
        accrual({ _id: "5", accrualDate: "2026-10-31", reversalDate: "2026-11-01" }),
      ],
      "2026-12-03",
    );
    assert.equal(a.open.count, 2);
    assert.equal(a.open.total, 1200.3);
  });
});

describe("status filter and figures", () => {
  it("counts each status for the sub-tabs", () => {
    const counts = accrualCounts([accrual({}), accrual({ accrualStatus: "matched" }), accrual({ accrualStatus: "open" }), accrual({ accrualStatus: "written_off" })]);
    assert.deepEqual(counts, { draft: 0, open: 2, reversed: 0, matched: 1, written_off: 1, archiving: 0, archived: 0 });
  });

  it("shows actual and variance only once something is matched", () => {
    assert.equal(accrualActualLabel(accrual({})), "—");
    assert.equal(varianceLabel(null), "—");
    const m = accrual({ matches: [{ invoiceId: "i", invoiceNumber: "INV-1", invoiceDate: "2026-12-04", amount: 2700, matchedAt: "" }], actual: 2700, variance: 200 });
    assert.equal(accrualActualLabel(m), "2,700.00");
    assert.equal(varianceLabel(200), "+200.00");
    assert.equal(varianceLabel(-150.5, "USD"), "−USD 150.50");
    assert.equal(varianceLabel(0), "0.00");
  });

  it("offers liability accounts for accrued liabilities", () => {
    const accounts = [
      { qbAccountId: "l", name: "Accrued Liabilities", accountType: "Other Current Liability", accountSubType: null, uses: ["liability"] },
      { qbAccountId: "e", name: "Legal", accountType: "Expense", accountSubType: null, uses: ["expense"] },
    ] as MonthEndAccountDto[];
    assert.deepEqual(accountOptionsFor(accounts, "liability"), [{ value: "l", label: "Accrued Liabilities" }]);
  });
});
