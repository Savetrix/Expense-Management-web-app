// Thunks for month-end adjustments (Scantrix_API /month-end): prepayments,
// fixed assets and accruals — one schedule shape, the path picks the kind. The company goes in X-QB-Id, attached by lib/api.ts.
// The Month-End page keeps the results in its own state — nothing here is
// shared app-wide, so there is no slice (same as store/admin/couponAdminApi.ts).
import { createAsyncThunk } from "@reduxjs/toolkit";

import api from "../../lib/api";

/** fixed_asset: straight-line depreciation of an asset bill. accrual: an expense booked before its bill (two journals). */
export type ScheduleKind = "prepayment" | "fixed_asset" | "accrual";
const PATHS: Record<ScheduleKind, string> = { prepayment: "/month-end/prepayments", fixed_asset: "/month-end/fixed-assets", accrual: "/month-end/accruals" };
const pathOf = (kind: ScheduleKind = "prepayment") => PATHS[kind];

export type PrepaymentStatus = "review" | "active" | "archived";
/** `completed` = active, every journal posted and the last one's date has come. */
export type PrepaymentDisplayStatus = PrepaymentStatus | "completed";
export type PrepaymentEntryStatus = "pending" | "posted" | "failed" | "removed";

/** One monthly release: Dr expense / Cr prepaid (an asset: Dr depreciation expense / Cr accumulated depreciation). */
export interface PrepaymentEntryDto {
  seq: number;
  /** The journal's date (YYYY-MM-DD): the period-start day of its month, except the last entry, dated on the period's end date (a catch-up: on the reference date). */
  date: string;
  periodStart: string;
  periodEnd: string;
  days: number;
  /** The months before release-from, released together on that date. */
  catchUp: boolean;
  /** How many months this entry covers (more than 1 only for a catch-up). */
  months: number;
  amount: number;
  /** Typed in on the draft instead of the calculated amount. */
  edited: boolean;
  /** A foreign bill's release in the home currency — what the journal actually posts. */
  homeAmount: number | null;
  balanceAfter: number;
  /** No journal (a release of 0.00). */
  trackedOnly: boolean;
  status: PrepaymentEntryStatus;
  externalId: string | null;
  /** Link to the journal in QuickBooks/Xero. */
  url: string | null;
  error: string | null;
  /** The call may have reached the books (timeout) — Retry posts it safely with the same key. */
  outcomeUnknown: boolean;
  postedAt: string | null;
}

export interface PrepaymentDto {
  _id: string;
  /** The version read; sent back on a PATCH so a stale view gets SCHEDULE_CHANGED. */
  generation?: number;
  /** null for an accrual (no source invoice). */
  invoiceId: string | null;
  kind: ScheduleKind;
  vendorName: string | null;
  /** The invoice number. */
  sourceRef: string | null;
  currency: string | null;
  /** What the bill put in the prepaid account (an asset: cost − salvage value, what's depreciated). */
  total: number;
  /** Set once a foreign bill is published: its journals release in this (home) currency. */
  homeCurrency: string | null;
  homeTotal: number | null;
  /** An asset: its in-service date. */
  startDate: string;
  /** An asset: the last day of depreciation, null until the useful life is set. */
  endDate: string | null;
  /** The reference date set by the user; null = automatic (today). */
  releaseFrom: string | null;
  /** The reference date in effect (today when automatic; null before the period starts). */
  referenceDate: string | null;
  referenceDateAuto: boolean;
  balanceAccountId: string | null;
  balanceAccountName: string | null;
  pnlAccountId: string | null;
  pnlAccountName: string | null;
  status: PrepaymentStatus;
  displayStatus: PrepaymentDisplayStatus;
  /** Months the service period covers. */
  months: number;
  /** Journal entries (a catch-up entry spans several months). */
  entryCount: number;
  releasedToDate: number;
  balance: number;
  /** The releases add up to the prepaid amount — publishing needs this. */
  balanced: boolean;
  /** How many releases were typed in instead of calculated. */
  editedCount: number;
  /** Typed releases were typed against other months: retype them before publishing. */
  releasesNeedReview?: boolean;
  postedCount: number;
  failedCount: number;
  /** A background job is running (posting or removing journals) — poll until false. */
  posting: boolean;
  /** What that job does: "publish" posts journals, "archive" removes them. */
  postingJob: "publish" | "archive" | null;
  entries: PrepaymentEntryDto[];
  lastError: string | null;
  /** e.g. "RECONNECT_REQUIRED", "PARTLY_POSTED", "OUTCOME_UNKNOWN", "REMOVE_FAILED". */
  lastErrorCode: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  // Fixed assets only (kind "fixed_asset"). balanceAccount = accumulated
  // depreciation, pnlAccount = depreciation expense.
  assetName?: string | null;
  inServiceDate?: string;
  cost?: number;
  salvageValue?: number;
  /** null = not set yet: no entries until it is. */
  usefulLifeMonths?: number | null;
  costAccountId?: string | null;
  costAccountName?: string | null;
  accumulatedDepreciation?: number;
  netBookValue?: number;
  // Accruals only (kind "accrual"): balanceAccount = accrued liabilities,
  // pnlAccount = the expense GL. Entry 1 is the accrual, entry 2 (`reverse`)
  // the reversal. Ignore releasedToDate/balance/balanced/referenceDate.
  description?: string;
  vendorDbId?: string;
  accrualDate?: string;
  reversalDate?: string;
  estimate?: number;
  recurring?: boolean;
  /** Made by publishing the previous month's recurring accrual. */
  recurringParentId?: string | null;
  closedAs?: "matched" | "written_off" | null;
  closedAt?: string | null;
  matches?: AccrualMatchDto[];
  /** Sum of the live matches (0 with none). */
  actual?: number;
  /** actual − estimate; null with no match. */
  variance?: number | null;
  accrualStatus?: AccrualStatus;
  /** Reversed, not settled, and the reversal month is over. Write-off only then. */
  flagged?: boolean;
  needsAttention?: boolean;
  /** Posted bills that can settle it (active, not settled) — suggested ones first. */
  candidates?: AccrualCandidateDto[];
  /** Drafts: the vendor's bills already in this month up to the accrual date. */
  alreadyInvoiced?: (AccrualInvoiceRef & { postedStatus: string })[];
  /** Open/reversed: the vendor's scanned invoices from the accrual's month still waiting to be posted (post one to match it). */
  awaitingPost?: AccrualInvoiceRef[];
}

/** A scanned invoice flagged as a prepayment / fixed asset that isn't posted yet (no schedule until it is). */
export interface AwaitingInvoiceDto {
  invoiceId: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  total: number | null;
  currency: string | null;
  servicePeriodStart: string | null;
  servicePeriodEnd: string | null;
  /** Fixed assets: the scan reads it as equipment, not coded to a fixed-asset account yet. */
  suggested: boolean;
}

export type AccrualStatus = "draft" | "open" | "reversed" | "matched" | "written_off" | "archiving" | "archived";

export interface AccrualInvoiceRef {
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  amount: number;
}
export interface AccrualMatchDto extends AccrualInvoiceRef {
  matchedAt: string;
}
export interface AccrualCandidateDto extends AccrualInvoiceRef {
  /** Within ±20% of what's still expected. */
  suggested: boolean;
}

export interface MonthEndSettingsDto {
  /** Off = the scanner never flags a prepayment (one can still be marked by hand). */
  prepaymentDetection: boolean;
  /** Invoices below this are expensed straight away. 0 = no minimum. */
  prepaymentMinAmount: number;
  /** The prepaid (asset) account; null = picked automatically on first use. */
  prepaidAccountId: string | null;
  /** Off = an invoice coded to a fixed-asset account is a plain bill unless marked by hand. */
  fixedAssetDetection: boolean;
  /** Scanned equipment not coded to a fixed-asset account is suggested as one only at or above this total. 0 = any. */
  fixedAssetMinAmount?: number;
  accumulatedDepreciationAccountId: string | null;
  depreciationExpenseAccountId: string | null;
  /** The accrued liabilities account; null = picked automatically on first use. */
  accruedLiabilitiesAccountId: string | null;
  /** Account kinds the company has nothing usable for yet (read-only, offered to create). */
  missingAccounts?: AccountUse[];
}

/** What a synced account can be used as (the API's ACCOUNT_KINDS). */
export type AccountUse = "prepaid" | "expense" | "fa_cost" | "accum_dep" | "dep_expense" | "liability" | "income";

export interface MonthEndAccountDto {
  qbAccountId: string;
  name: string;
  accountType: string;
  accountSubType: string | null;
  uses: AccountUse[];
}

export interface MonthEndRequestError {
  message: string;
  statusCode?: number;
  code?: string;
}

interface AxiosLikeError {
  message?: string;
  response?: { status?: number; data?: { message?: string; data?: { code?: string } | null } };
}

const toError = (error: unknown, fallback: string): MonthEndRequestError => {
  const e = error as AxiosLikeError | undefined;
  return {
    message: e?.response?.data?.message || e?.message || fallback,
    statusCode: e?.response?.status,
    code: e?.response?.data?.data?.code,
  };
};

type Config = { rejectValue: MonthEndRequestError };

/** Every synced account tagged with its uses (needs REVIEW_EDIT_GL — a contributor gets 403). */
export const fetchMonthEndAccounts = createAsyncThunk<MonthEndAccountDto[], void, Config>("monthEnd/fetchAccounts", async (_, { rejectWithValue }) => {
  try {
    const { data } = await api.get("/month-end/accounts");
    return data?.data?.accounts ?? [];
  } catch (error) {
    return rejectWithValue(toError(error, "Couldn't load the accounts."));
  }
});

export const fetchPrepayments = createAsyncThunk<PrepaymentDto[], { invoiceId?: string; kind?: ScheduleKind } | void, Config>(
  "monthEnd/fetchPrepayments",
  async (args, { rejectWithValue }) => {
    try {
      const { data } = await api.get(pathOf(args?.kind), { params: args?.invoiceId ? { invoiceId: args.invoiceId } : undefined });
      return data?.data?.prepayments ?? [];
    } catch (error) {
      return rejectWithValue(
        toError(error, args?.kind === "fixed_asset" ? "Couldn't load fixed assets." : args?.kind === "accrual" ? "Couldn't load accruals." : "Couldn't load prepayments."),
      );
    }
  },
);

/** The Month-End page's list of one kind: its schedules and the scanned invoices waiting to be posted. */
export const fetchMonthEndList = createAsyncThunk<{ prepayments: PrepaymentDto[]; awaiting: AwaitingInvoiceDto[] }, { kind: ScheduleKind }, Config>(
  "monthEnd/fetchMonthEndList",
  async ({ kind }, { rejectWithValue }) => {
    try {
      const { data } = await api.get(pathOf(kind));
      return { prepayments: data?.data?.prepayments ?? [], awaiting: data?.data?.awaiting ?? [] };
    } catch (error) {
      return rejectWithValue(toError(error, kind === "fixed_asset" ? "Couldn't load fixed assets." : kind === "accrual" ? "Couldn't load accruals." : "Couldn't load prepayments."));
    }
  },
);

/** Which schedule: its id and kind (an id under the other kind's path is a 404). */
export interface ScheduleRef {
  id: string;
  kind?: ScheduleKind;
}

export const fetchPrepayment = createAsyncThunk<PrepaymentDto, ScheduleRef, Config>("monthEnd/fetchPrepayment", async ({ id, kind }, { rejectWithValue }) => {
  try {
    const { data } = await api.get(`${pathOf(kind)}/${id}`);
    return data.data.prepayment;
  } catch (error) {
    return rejectWithValue(toError(error, "Couldn't load the schedule."));
  }
});

/** The prepaid (an asset's cost) account isn't patchable — it's wherever the bill was posted. */
export type PrepaymentPatch = Partial<{
  startDate: string;
  /** Prepayments only — an asset's end follows from its useful life (END_DATE_DERIVED). */
  endDate: string;
  releaseFrom: string | null;
  pnlAccountId: string | null;
  /** Fixed assets: the accumulated depreciation account. */
  balanceAccountId: string | null;
  assetName: string | null;
  /** 1–120, null = not set. */
  usefulLifeMonths: number | null;
  /** 0 or more, below the cost. */
  salvageValue: number;
  /** Edited releases by entry number; null = back to the calculated ones. Changing the period drops them. */
  amounts: { seq: number; amount: number }[] | null;
}> &
  Partial<Omit<AccrualBody, "pnlAccountId" | "balanceAccountId">>;

/** An accrual draft's fields (POST /accruals; PATCH takes any of them). balanceAccountId omitted/null = the company default. */
export interface AccrualBody {
  vendorId: string;
  description: string;
  pnlAccountId: string;
  amount: number;
  balanceAccountId?: string | null;
  accrualDate?: string;
  reversalDate?: string;
  recurring?: boolean;
}

/** Only while in review — the schedule is recalculated server-side. */
export const updatePrepayment = createAsyncThunk<PrepaymentDto, ScheduleRef & { patch: PrepaymentPatch; generation?: number }, Config>(
  "monthEnd/updatePrepayment",
  async ({ id, kind, patch, generation }, { rejectWithValue }) => {
    try {
      const { data } = await api.patch(`${pathOf(kind)}/${id}`, generation != null ? { ...patch, generation } : patch);
      return data.data.prepayment;
    } catch (error) {
      return rejectWithValue(toError(error, "Couldn't update the schedule."));
    }
  },
);

const action = (name: string, path: string, fallback: string) =>
  createAsyncThunk<PrepaymentDto, ScheduleRef, Config>(`monthEnd/${name}`, async ({ id, kind }, { rejectWithValue }) => {
    try {
      const { data } = await api.post(`${pathOf(kind)}/${id}/${path}`, undefined, { timeout: 120_000 });
      return data.data.prepayment;
    } catch (error) {
      return rejectWithValue(toError(error, fallback));
    }
  });

/** Posts every journal (in the background — the result says `posting: true` until done). */
export const publishPrepayment = action("publishPrepayment", "publish", "Couldn't publish the schedule.");
/** Posts the journals a publish couldn't. */
export const retryPrepayment = action("retryPrepayment", "retry", "Couldn't retry the schedule.");
/** A draft is archived at once; a published one's journals are removed first, in the background (`posting` + `postingJob: "archive"`). */
export const archivePrepayment = action("archivePrepayment", "archive", "Couldn't archive the schedule.");
export const unarchivePrepayment = action("unarchivePrepayment", "unarchive", "Couldn't restore the schedule.");
/** Accruals (pass kind "accrual"): status only, nothing posts. Write-off needs `flagged`; reopen undoes matched / written off. */
export const writeOffAccrual = action("writeOffAccrual", "write-off", "Couldn't write off the accrual.");
export const reopenAccrual = action("reopenAccrual", "reopen", "Couldn't reopen the accrual.");

/** A draft; publish it with publishPrepayment({ id, kind: "accrual" }). */
export const createAccrual = createAsyncThunk<PrepaymentDto, AccrualBody, Config>("monthEnd/createAccrual", async (body, { rejectWithValue }) => {
  try {
    const { data } = await api.post(PATHS.accrual, body);
    return data.data.prepayment;
  } catch (error) {
    return rejectWithValue(toError(error, "Couldn't save the accrual."));
  }
});

/** final false = a partial match (more bills to come). amount defaults to what's left of the bill on the expense GL. */
export const matchAccrual = createAsyncThunk<PrepaymentDto, { id: string; invoiceId: string; amount?: number; final?: boolean }, Config>(
  "monthEnd/matchAccrual",
  async ({ id, ...body }, { rejectWithValue }) => {
    try {
      const { data } = await api.post(`${PATHS.accrual}/${id}/match`, body);
      return data.data.prepayment;
    } catch (error) {
      return rejectWithValue(toError(error, "Couldn't match the invoice."));
    }
  },
);

export const unmatchAccrual = createAsyncThunk<PrepaymentDto, { id: string; invoiceId: string }, Config>(
  "monthEnd/unmatchAccrual",
  async ({ id, invoiceId }, { rejectWithValue }) => {
    try {
      const { data } = await api.delete(`${PATHS.accrual}/${id}/matches/${invoiceId}`);
      return data.data.prepayment;
    } catch (error) {
      return rejectWithValue(toError(error, "Couldn't remove the match."));
    }
  },
);

export const fetchMonthEndSettings = createAsyncThunk<MonthEndSettingsDto, void, Config>("monthEnd/fetchSettings", async (_, { rejectWithValue }) => {
  try {
    const { data } = await api.get("/month-end/settings");
    return data.data.settings;
  } catch (error) {
    return rejectWithValue(toError(error, "Couldn't load month-end settings."));
  }
});

export const saveMonthEndSettings = createAsyncThunk<MonthEndSettingsDto, Partial<Omit<MonthEndSettingsDto, "missingAccounts">>, Config>(
  "monthEnd/saveSettings",
  async (patch, { rejectWithValue }) => {
    try {
      const { data } = await api.put("/month-end/settings", patch);
      return data.data.settings;
    } catch (error) {
      return rejectWithValue(toError(error, "Couldn't save the settings."));
    }
  },
);
