"use client";

import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Modal } from "@/components/v2/ui";
import { showToast } from "@/lib/dialogManager";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { fetchMonthEndSettings, saveMonthEndSettings } from "@/store/monthEnd/monthEndApi";
import type { AccountUse, MonthEndSettingsDto } from "@/store/monthEnd/monthEndApi";
import { createQuickBooksAccount } from "@/store/quickBooks/quickBooksApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";

import { accountOptionsFor } from "./format";
import { ERROR_NOTE_CLASS, NOTE_CLASS, SECTION_TITLE_CLASS, SelectField, TextField, useMonthEndAccounts } from "./shared";

interface Props {
  settings: MonthEndSettingsDto;
  canEdit: boolean;
  onClose: () => void;
  onSaved: (settings: MonthEndSettingsDto) => void;
}

type FaUse = Extract<AccountUse, "fa_cost" | "accum_dep" | "dep_expense">;
type NewAccountUse = FaUse | "liability";

// What a missing account is created as, per provider (types the API's
// ACCOUNT_KINDS accept for that use; the liability is named so the API's
// auto-pick finds it). Xero also needs a code, typed in.
const NEW_ACCOUNT: Record<NewAccountUse, { label: string; quickbooks: { name: string; accountType: string; accountSubType: string }; xero: { name: string; accountType: string } }> = {
  fa_cost: {
    label: "fixed-asset (cost)",
    quickbooks: { name: "Equipment", accountType: "Fixed Asset", accountSubType: "MachineryAndEquipment" },
    xero: { name: "Equipment", accountType: "FIXED" },
  },
  accum_dep: {
    label: "accumulated depreciation",
    quickbooks: { name: "Accumulated Depreciation", accountType: "Fixed Asset", accountSubType: "AccumulatedDepreciation" },
    xero: { name: "Less Accumulated Depreciation", accountType: "FIXED" },
  },
  dep_expense: {
    label: "depreciation expense",
    quickbooks: { name: "Depreciation", accountType: "Other Expense", accountSubType: "Depreciation" },
    xero: { name: "Depreciation", accountType: "DEPRECIATN" },
  },
  liability: {
    label: "accrued liabilities",
    quickbooks: { name: "Accrued Liabilities", accountType: "Other Current Liability", accountSubType: "AccruedLiabilities" },
    xero: { name: "Accruals", accountType: "CURRLIAB" },
  },
};

/** "No … account yet" + Create in QuickBooks/Xero (POST /accounting/accounts). */
export function CreateAccountRow({ use, onCreated }: { use: NewAccountUse; onCreated: (accountId: string) => Promise<void> }) {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const accessToken = useAppSelector((state) => state.auth.user?.data?.accessToken);
  const spec = NEW_ACCOUNT[use];
  const fields = provider.id === "xero" ? spec.xero : spec.quickbooks;
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const create = async () => {
    if (provider.accountCodeRequired && !code.trim()) return setError(`${provider.name} needs an account code.`);
    if (!accessToken) return;
    setBusy(true);
    setError("");
    const r = await dispatch(createQuickBooksAccount({ accessToken, ...fields, code: code.trim() || undefined }));
    if (createQuickBooksAccount.fulfilled.match(r)) {
      await onCreated(r.payload?.data?.account?.qbAccountId ?? "");
      showToast(`${fields.name} created in ${provider.name}.`, "success");
    } else {
      setError((r.payload as { message?: string } | undefined)?.message ?? "Couldn't create the account.");
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-[var(--space-xs)] rounded-md border border-warning/40 bg-warning/10 p-[var(--space-sm)]">
      <p className="text-caption text-content-primary">
        No {spec.label} account yet. Create &ldquo;{fields.name}&rdquo; in {provider.name}?
      </p>
      <div className="flex flex-wrap items-center gap-[var(--space-sm)]">
        {provider.accountCodeRequired && (
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Account code"
            aria-label={`Account code for ${fields.name}`}
            className="h-9 w-[140px] rounded-md border border-border bg-page px-[var(--space-sm)] text-body-sm text-content-primary focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        )}
        <Button size="sm" variant="outline" onClick={create} loading={busy}>
          Create in {provider.name}
        </Button>
      </div>
      {error && <p className="text-caption font-semibold text-error">{error}</p>}
    </div>
  );
}

export function MonthEndSettingsModal({ settings: initial, canEdit, onClose, onSaved }: Props) {
  const dispatch = useAppDispatch();
  const [settings, setSettings] = useState(initial);
  const [detection, setDetection] = useState(initial.prepaymentDetection);
  const [minAmount, setMinAmount] = useState(String(initial.prepaymentMinAmount ?? 0));
  const [prepaidAccountId, setPrepaidAccountId] = useState(initial.prepaidAccountId ?? "");
  const [faDetection, setFaDetection] = useState(initial.fixedAssetDetection ?? true);
  const [faMinAmount, setFaMinAmount] = useState(String(initial.fixedAssetMinAmount ?? 1000));
  const [accumDepId, setAccumDepId] = useState(initial.accumulatedDepreciationAccountId ?? "");
  const [depExpenseId, setDepExpenseId] = useState(initial.depreciationExpenseAccountId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { accounts, reload } = useMonthEndAccounts();
  const [accruedId, setAccruedId] = useState(initial.accruedLiabilitiesAccountId ?? "");
  // The API never lists a liability as missing (the accrual form offers it).
  const missing = (settings.missingAccounts ?? []).filter((u): u is FaUse => u in NEW_ACCOUNT && u !== "liability");

  // A new account: pick it (when nothing was chosen) and re-read what's still missing.
  const afterCreate = (use: FaUse) => async (accountId: string) => {
    reload();
    if (use === "accum_dep" && !accumDepId) setAccumDepId(accountId);
    if (use === "dep_expense" && !depExpenseId) setDepExpenseId(accountId);
    const r = await dispatch(fetchMonthEndSettings());
    if (fetchMonthEndSettings.fulfilled.match(r)) {
      setSettings(r.payload);
      onSaved(r.payload);
    }
  };

  const save = async () => {
    const min = Number(minAmount);
    if (!Number.isFinite(min) || min < 0) return setError("Enter a minimum of 0 or more.");
    const faMin = Number(faMinAmount);
    if (faMinAmount.trim() === "" || !Number.isFinite(faMin) || faMin < 0) return setError("Enter a fixed-asset minimum of 0 or more.");
    setSaving(true);
    setError("");
    const result = await dispatch(
      // "" = back to picking it automatically.
      saveMonthEndSettings({
        prepaymentDetection: detection,
        prepaymentMinAmount: min,
        prepaidAccountId: prepaidAccountId || null,
        fixedAssetDetection: faDetection,
        fixedAssetMinAmount: faMin,
        accumulatedDepreciationAccountId: accumDepId || null,
        depreciationExpenseAccountId: depExpenseId || null,
        accruedLiabilitiesAccountId: accruedId || null,
      }),
    );
    setSaving(false);
    if (saveMonthEndSettings.fulfilled.match(result)) {
      onSaved(result.payload);
      showToast("Settings saved.", "success");
      onClose();
    } else {
      setError(result.payload?.message ?? "Couldn't save the settings.");
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Month-end settings"
      widthClassName="max-w-lg"
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose}>
            {canEdit ? "Cancel" : "Close"}
          </Button>
          {canEdit && (
            <Button size="sm" onClick={save} loading={saving}>
              Save settings
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-[var(--space-md)]">
        <p className={SECTION_TITLE_CLASS}>Prepayments</p>
        <div className="flex items-center justify-between gap-[var(--space-md)] rounded-md border border-border bg-page p-[var(--space-sm)]">
          <div className="min-w-0">
            <p className="text-body-sm font-semibold text-content-primary">Detect prepayments</p>
            <p className="text-caption text-content-secondary">Flag invoices whose service period is 30 days or more and runs into another month.</p>
          </div>
          <Switch checked={detection} onChange={setDetection} disabled={!canEdit} label="Detect prepayments" />
        </div>
        <TextField
          label="Minimum amount"
          type="number"
          value={minAmount}
          onChange={setMinAmount}
          disabled={!canEdit}
          hint="Invoices below this total are expensed straight away even if they cover several months. 0 = no minimum."
        />
        <SelectField
          label="Prepaid account"
          value={prepaidAccountId}
          onChange={setPrepaidAccountId}
          options={[{ value: "", label: "Pick automatically (an account named Prepaid…)" }, ...accountOptionsFor(accounts, "prepaid", [initial.prepaidAccountId])]}
          disabled={!canEdit}
          hint="The asset account prepayment bills post to and their journals release from."
        />

        <p className={`${SECTION_TITLE_CLASS} mt-[var(--space-sm)]`}>Fixed assets</p>
        <div className="flex items-center justify-between gap-[var(--space-md)] rounded-md border border-border bg-page p-[var(--space-sm)]">
          <div className="min-w-0">
            <p className="text-body-sm font-semibold text-content-primary">Detect fixed assets</p>
            <p className="text-caption text-content-secondary">
              Invoices coded to a fixed-asset account get a depreciation schedule. If you depreciate assets elsewhere (your accountant, QuickBooks
              Advanced or Xero&apos;s Fixed Assets module), turn this off to avoid double depreciation.
            </p>
          </div>
          <Switch checked={faDetection} onChange={setFaDetection} disabled={!canEdit} label="Detect fixed assets" />
        </div>
        <TextField
          label="Suggest equipment as a fixed asset from"
          type="number"
          value={faMinAmount}
          onChange={setFaMinAmount}
          disabled={!canEdit}
          hint="An invoice the scan reads as equipment (a laptop, furniture…) is offered as a fixed asset when its total is at least this. 0 = any amount."
        />
        <SelectField
          label="Accumulated depreciation account"
          value={accumDepId}
          onChange={setAccumDepId}
          options={[{ value: "", label: "Pick automatically" }, ...accountOptionsFor(accounts, "accum_dep", [initial.accumulatedDepreciationAccountId])]}
          disabled={!canEdit}
          hint="Credited by every depreciation journal."
        />
        <SelectField
          label="Depreciation expense account"
          value={depExpenseId}
          onChange={setDepExpenseId}
          options={[{ value: "", label: "Pick automatically" }, ...accountOptionsFor(accounts, "dep_expense", [initial.depreciationExpenseAccountId])]}
          disabled={!canEdit}
          hint="Debited by every depreciation journal."
        />
        {canEdit && missing.map((use) => <CreateAccountRow key={use} use={use} onCreated={afterCreate(use)} />)}

        <p className={`${SECTION_TITLE_CLASS} mt-[var(--space-sm)]`}>Accruals</p>
        <SelectField
          label="Accrued liabilities account"
          value={accruedId}
          onChange={setAccruedId}
          options={[{ value: "", label: "Pick automatically (an account named Accru…)" }, ...accountOptionsFor(accounts, "liability", [initial.accruedLiabilitiesAccountId])]}
          disabled={!canEdit}
          hint="Credited by every accrual journal (debited by its reversal), unless an accrual picks another."
        />

        {error && <p className={ERROR_NOTE_CLASS}>{error}</p>}
        <p className={NOTE_CLASS}>Changes apply to invoices scanned or posted from now on. Schedules already made keep their accounts.</p>
      </div>
    </Modal>
  );
}
