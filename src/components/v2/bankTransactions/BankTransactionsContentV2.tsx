"use client";

import { AlertTriangle, FileUp, Landmark } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { PageHeader, Tabs } from "@/components/v2/ui";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { confirmDialog, showToast } from "@/lib/dialogManager";
import {
  bulkUpdateBankTransactions,
  checkFoundInLedger,
  linkFoundEntry,
  unlinkFoundEntry,
  fetchBankAccounts,
  fetchBankTransactions,
  fetchLedgerAccounts,
  fetchPaidBills,
  importBankCsv,
  postBankTransactions,
  updateBankTransaction,
  fetchSuggestionSettings,
  fetchOpenBills,
  fetchOpenInvoices,
  fetchCustomers,
  createCustomer,
  type CustomerDto,
  type OpenInvoiceDto,
  refuseTransferPair,
  syncDueBanks,
  type OpenBillDto,
  ALL_FEATURES_OFF,
  type BankTxnPatch,
  type SuggestionSettingsDto,
} from "@/store/bankFeeds/bankFeedsApi";
import { getInvoices, postInvoiceToQuickBooks } from "@/store/invoice/invoiceApi";
import { useActiveProvider } from "@/store/quickBooks/useActiveProvider";
import { selectActiveHomeCurrency } from "@/store/quickBooks/quickBooksSlice";
import { requestAiPick, requestHistoryRead, requestSimilarSync } from "@/components/v2/suggestions/historyClient";

import { AccountCards } from "./AccountCards";
import { accountCards, accountKeyOf, readSavedAccount, saveAccount } from "./accountFilter";
import { useBankLookups } from "./coding";
import { ConnectBankModal } from "./ConnectBankModal";
import { ConnectedAccountsTab } from "./ConnectedAccountsTab";
import { tabOf } from "./listView";
import { ImportFileModal } from "./ImportFileModal";
import { closedBills, invoicesLeft, toCandidates, withLedgerBills, withLedgerInvoices, type StrongSuggestion } from "./matching";
import { fetchPaperwork } from "./paperworkClient";
import { PaperworkTab } from "./PaperworkTab";
import { TransactionModal } from "./TransactionModal";
import { currencyMismatch, lineCurrency, lineLedgerId } from "./glList";
import { billReadiness } from "./billPay";
import { vendorNameKey } from "./lineCoding";
import { confirmThenPost } from "./postWarning";
import { findTransferPairs, pairPatches, type TransferPair } from "./transferPairs";
import { ledgerBlock, TransactionsTab } from "./TransactionsTab";
import type { BankAccount, BankTransaction, CustomersStatus } from "./types";

type Tab = "transactions" | "accounts" | "requests";

export function BankTransactionsContentV2() {
  const dispatch = useAppDispatch();
  const provider = useActiveProvider();
  const { pendingInvoices, autoPostedInvoices, manualPostedInvoices, invoices, loading } = useAppSelector((s) => s.invoice);
  const glAccounts = useAppSelector((s) => s.quickBooks.accounts);

  // ?tab=requests opens Paperwork requests (the link in the request email).
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<Tab>(searchParams.get("tab") === "requests" ? "requests" : "transactions");
  const [openRequests, setOpenRequests] = useState<number | undefined>(undefined);
  const [requestsKey, setRequestsKey] = useState(0);
  const qbConnectionId = useAppSelector((s) => s.quickBooks.qbConnectionId);
  // Mirrors the server's role rules (lib/bankFeeds/door.ts): owners and admins
  // connect banks; accountants code and post; contributors have no bank access.
  const connections = useAppSelector((s) => s.quickBooks.connections);
  const active = connections.length === 1 ? connections[0] : connections.find((c) => c._id === qbConnectionId);
  const role = active?.role?.toLowerCase();
  const canConnect = role !== "accountant" && role !== "contributor";
  const noAccess = role === "contributor";
  // Owners, admins and accountants may post (APPROVE_POST_QBO on the backend).
  const canPost = !noAccess;
  // How many paperwork requests are still open, for the tab.
  useEffect(() => {
    if (!qbConnectionId || noAccess) return;
    let cancelled = false;
    fetchPaperwork(qbConnectionId).then(
      (r) => !cancelled && setOpenRequests(r.requests.filter((x) => x.status === "open").length),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [qbConnectionId, noAccess, requestsKey]);
  const bank = useAppSelector((s) => s.bankFeeds);
  const ledger = {
    accounts: bank.ledgerAccountsConnectionId === qbConnectionId ? bank.ledgerAccounts : [],
    reason: bank.ledgerReason,
    error: bank.ledgerError,
  };
  const sendingIds = useMemo(() => new Set(bank.postingIds), [bank.postingIds]);
  const named = bank.qbConnectionId === qbConnectionId ? bank.named : [];
  const homeCurrency = useAppSelector(selectActiveHomeCurrency);
  const refreshAccounts = () => {
    void dispatch(fetchLedgerAccounts({ refresh: true })).then((r) => {
      if (!fetchLedgerAccounts.fulfilled.match(r)) return;
      // The server also read the vendors again and re-scored the lines.
      dispatch(fetchBankTransactions());
      showToast("Account and vendor lists read again.", "success");
    });
  };
  const bankAccounts: BankAccount[] = bank.qbConnectionId === qbConnectionId ? bank.accounts : [];
  const txns: BankTransaction[] = bank.transactionsConnectionId === qbConnectionId ? bank.transactions : [];
  // The account picked on the cards, remembered per company; one that is gone falls back to all accounts.
  const cards = accountCards({ bankAccounts, named, chart: ledger.accounts, homeCurrency, txns });
  const [pickedAccounts, setPickedAccounts] = useState<Record<string, string>>({});
  const wantedAccount = qbConnectionId ? (pickedAccounts[qbConnectionId] ?? readSavedAccount(qbConnectionId)) : "";
  const account = cards.some((c) => c.key === wantedAccount) ? wantedAccount : "";
  const pickAccount = (key: string) => {
    if (!qbConnectionId) return;
    setPickedAccounts((prev) => ({ ...prev, [qbConnectionId]: key }));
    saveAccount(qbConnectionId, key);
  };
  const accountTxns = useMemo(() => {
    const keyOf = accountKeyOf(bankAccounts);
    return account ? txns.filter((t) => keyOf(t) === account) : txns;
  }, [txns, bankAccounts, account]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [relogin, setRelogin] = useState<BankAccount | null>(null);
  const lookups = useBankLookups();
  // After a decision the server re-scores lines with the same payee in the
  // background; reload shortly after so lines ScanTrix just coded show it.
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetchSoon = () => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => dispatch(fetchBankTransactions()), 1500);
  };
  const [importOpen, setImportOpen] = useState(false);
  // "/bank-transactions?open=<id>" (from an invoice's "Matching bank transaction
  // found") opens that line once it has loaded.
  const [openId, setOpenId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("open"),
  );

  // Bills are only needed for matching; load them if nothing is cached yet.
  const noInvoices = pendingInvoices.length + autoPostedInvoices.length + manualPostedInvoices.length === 0 && invoices.length === 0;
  useEffect(() => {
    if (noInvoices && !loading) dispatch(getInvoices());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Bank accounts belong to the company picked in the header: reload on switch.
  useEffect(() => {
    if (!qbConnectionId) return;
    dispatch(fetchBankAccounts());
    dispatch(fetchBankTransactions());
  }, [dispatch, qbConnectionId]);

  // The chart of accounts in QuickBooks/Xero: bank accounts to map to, income
  // accounts for money coming in, and whether sending works at all.
  useEffect(() => {
    if (!qbConnectionId || !canPost) return;
    let timer: number | undefined;
    // One quiet retry of a failure that isn't "reconnect": a lost first call left only the backend's expense accounts all visit (23 Dec).
    void dispatch(fetchLedgerAccounts()).then((r) => {
      if (fetchLedgerAccounts.rejected.match(r) && !r.payload?.reason) timer = window.setTimeout(() => dispatch(fetchLedgerAccounts()), 3000);
    });
    return () => window.clearTimeout(timer);
  }, [dispatch, qbConnectionId, canPost]);

  // Goes up after a payment is sent: the open bills and invoices are read again, so what is left to pay is right (30 Dec).
  const [paidKey, setPaidKey] = useState(0);
  const sendLines = async (ids: string[]) => {
    const result = await dispatch(postBankTransactions({ ids }));
    if (!postBankTransactions.fulfilled.match(result)) {
      showToast(result.payload?.message ?? `Couldn't send to ${provider.name}.`, "error");
      if (result.payload?.reason) dispatch(fetchLedgerAccounts());
      return;
    }
    const { results } = result.payload;
    const sent = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    if (results.some((r) => r.transaction?.status === "matched")) setPaidKey((n) => n + 1);
    if (failed.length === 0) showToast(sent === 1 ? `Sent to ${provider.name}.` : `${sent} lines sent to ${provider.name}.`, "success");
    else showToast(`${sent > 0 ? `${sent} sent. ` : ""}${failed.length} not sent: ${failed[0].error ?? "try again"}`, sent > 0 ? "warning" : "error");
    if (failed.some((r) => r.code === "scope" || r.code === "reconnect" || r.code === "not_configured")) dispatch(fetchLedgerAccounts());
    // The other side of a transfer may have been marked as sent too.
    if (results.some((r) => r.transaction?.status === "transfer")) dispatch(fetchBankTransactions());
  };

  // New bank lines without "Sync now" (24 Nov): when the page opens and every
  // 5 minutes while it is visible, the server syncs any bank login not synced
  // for 15 minutes (the safety net for a missing or late Plaid webhook).
  useEffect(() => {
    if (!qbConnectionId || bankAccounts.length === 0) return;
    const due = () => {
      if (document.visibilityState !== "visible") return;
      void dispatch(syncDueBanks()).then((r) => {
        if (syncDueBanks.fulfilled.match(r) && r.payload.added > 0) {
          dispatch(fetchBankTransactions());
          dispatch(fetchBankAccounts());
        }
      });
    };
    due();
    const timer = window.setInterval(due, 5 * 60_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, qbConnectionId, bankAccounts.length > 0]);

  // New lines arrive through Plaid's webhook while the page is open; check
  // every 30 seconds (only while the tab is visible) and on coming back to the
  // tab, so they appear without a reload.
  useEffect(() => {
    if (!qbConnectionId) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      dispatch(fetchBankAccounts());
      dispatch(fetchBankTransactions());
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [dispatch, qbConnectionId]);

  // Bills entered straight into QuickBooks/Xero are candidates too (24 Nov), read when the page opens and every 5 minutes.
  const [ledgerBills, setLedgerBills] = useState<OpenBillDto[]>([]);
  // Money in is matched to open customer invoices (#55, 21 Dec), read alongside the bills.
  const [ledgerInvoices, setLedgerInvoices] = useState<OpenInvoiceDto[]>([]);
  const allCandidates = useMemo(
    () => withLedgerInvoices(withLedgerBills(toCandidates(pendingInvoices, autoPostedInvoices, manualPostedInvoices), ledgerBills), ledgerInvoices),
    [pendingInvoices, autoPostedInvoices, manualPostedInvoices, ledgerBills, ledgerInvoices],
  );
  // Customer invoices with what is left after the lines already matched to them (30 Dec).
  const candidates = useMemo(() => invoicesLeft(allCandidates, txns), [allCandidates, txns]);
  // The Payee box on money in lists customers (#56); a new one is added in QuickBooks/Xero.
  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  // Read when the page opens, retried once by itself and then from the box. A failure is
  // said in the box (23 Dec): the list was silently empty, so only "Add as new customer"
  // was left, which makes duplicates in QuickBooks.
  const [customersTry, setCustomersTry] = useState(0);
  const customersKey = `${qbConnectionId}:${customersTry}`;
  const [customersResult, setCustomersResult] = useState<{ key: string; failed: string | null } | null>(null);
  const customersStatus: CustomersStatus = customersResult?.key !== customersKey ? { state: "loading" } : customersResult.failed !== null ? { state: "failed", message: customersResult.failed } : { state: "ready" };
  useEffect(() => {
    setCustomers([]);
    if (!qbConnectionId || !canPost) return;
    let cancelled = false;
    let timer: number | undefined;
    const read = (attempt: number) => {
      void dispatch(fetchCustomers()).then((r) => {
        if (cancelled) return;
        if (fetchCustomers.fulfilled.match(r)) {
          setCustomers(r.payload);
          setCustomersResult({ key: customersKey, failed: null });
        } else if (attempt === 0 && !r.payload?.reason) timer = window.setTimeout(() => read(1), 3000);
        else setCustomersResult({ key: customersKey, failed: r.payload?.message ?? `Customers couldn't be loaded from ${provider.name}.` });
      });
    };
    read(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dispatch, qbConnectionId, canPost, customersKey, provider.name]);
  const retryCustomers = () => setCustomersTry((n) => n + 1);
  const addCustomer = async (name: string): Promise<CustomerDto | null> => {
    const r = await dispatch(createCustomer(name));
    if (!createCustomer.fulfilled.match(r)) {
      showToast(r.payload?.message ?? `Couldn't add the customer in ${provider.name}.`, "error");
      return null;
    }
    setCustomers((prev) => [...prev, r.payload].sort((a, b) => a.name.localeCompare(b.name)));
    showToast(`${r.payload.name} added as a customer in ${provider.name}.`, "success");
    return r.payload;
  };
  // Bills paid in QuickBooks/Xero (or matched to a line already) aren't offered
  // for a match. Asked once per set of bills; on failure every bill is offered.
  const billIdsKey = useMemo(() => Array.from(new Set(candidates.filter((c) => c.kind !== "invoice").map((c) => c.billId).filter(Boolean))).sort().join(","), [candidates]);
  const [paidBills, setPaidBills] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!qbConnectionId || !billIdsKey) return;
    let cancelled = false;
    void dispatch(fetchPaidBills(billIdsKey.split(","))).then((r) => {
      if (!cancelled && fetchPaidBills.fulfilled.match(r)) setPaidBills(new Set(r.payload));
    });
    return () => {
      cancelled = true;
    };
  }, [dispatch, qbConnectionId, billIdsKey]);
  const closed = useMemo(() => closedBills(txns, candidates, paidBills), [txns, candidates, paidBills]);

  // Auto-classification and the 24 Nov feature switches (Autopilot > Settings); all off until they load.
  const [settings, setSettings] = useState<SuggestionSettingsDto | null>(null);
  useEffect(() => {
    if (!qbConnectionId) return;
    let cancelled = false;
    void dispatch(fetchSuggestionSettings()).then((r) => {
      if (!cancelled && fetchSuggestionSettings.fulfilled.match(r)) setSettings(r.payload);
    });
    return () => {
      cancelled = true;
    };
  }, [dispatch, qbConnectionId]);
  const mode = settings?.autoClassification ?? "fill";
  const features = settings?.features ?? ALL_FEATURES_OFF;
  useEffect(() => {
    if (!qbConnectionId || !canPost || !features.autoMatch) {
      setLedgerBills([]);
      setLedgerInvoices([]);
      return;
    }
    let cancelled = false;
    const read = () => {
      void dispatch(fetchOpenBills()).then((r) => {
        if (!cancelled && fetchOpenBills.fulfilled.match(r)) setLedgerBills(r.payload);
      });
      void dispatch(fetchOpenInvoices()).then((r) => {
        if (!cancelled && fetchOpenInvoices.fulfilled.match(r)) setLedgerInvoices(r.payload);
      });
    };
    read();
    const timer = window.setInterval(() => document.visibilityState === "visible" && read(), 5 * 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [dispatch, qbConnectionId, canPost, features.autoMatch, paidKey]);
  // Suggested transfers: one clean pair between two mapped accounts (transferPairs.ts).
  const pairs = useMemo(
    () =>
      features.transferSuggestions
        ? findTransferPairs(txns, {
            ledgerIdOf: (t) => lineLedgerId(t, bankAccounts, named),
            currencyOf: (t) => lineCurrency(t, { bankAccounts, named, chart: ledger.accounts, homeCurrency }),
          })
        : [],
    [features.transferSuggestions, txns, bankAccounts, named, ledger.accounts, homeCurrency],
  );

  // Every decision is saved on the server. A status change carries the line's
  // version, so a teammate's newer change is never overwritten; field edits
  // (GL, payee) are last-write-wins so quick successive edits never collide.
  const patchOne = async (id: string, patch: Partial<BankTransaction>) => {
    const row = txns.find((t) => t.id === id);
    const result = await dispatch(updateBankTransaction({ id, patch: patch as BankTxnPatch, version: "status" in patch ? row?.version : undefined }));
    if (updateBankTransaction.rejected.match(result)) showToast(result.payload?.message ?? "Couldn't save that change.", "error");
    else refetchSoon();
  };
  const patchMany = async (ids: string[], patch: Partial<BankTransaction>) => {
    if (ids.length === 1) return patchOne(ids[0], patch);
    const result = await dispatch(bulkUpdateBankTransactions({ ids, patch: patch as BankTxnPatch }));
    if (bulkUpdateBankTransactions.fulfilled.match(result)) {
      const { updated, failed } = result.payload;
      if (failed.length > 0) showToast(`${updated.length} saved, ${failed.length} not: ${failed[0].error}`, "warning");
      refetchSoon();
    } else showToast(result.payload?.message ?? "Couldn't save those changes.", "error");
  };
  // Post and Accept send to QuickBooks/Xero straight away (Saurabh, 11 Nov:
  // "nothing in between"): save the decision, then send it. One line carries
  // its version, so a teammate's newer change isn't overwritten. A line that
  // can't go yet (a match whose bill isn't in the books, sending switched off)
  // stays in To review or Matched, with the reason.
  const saveAndSend = async (items: { txn: BankTransaction; patch: Partial<BankTransaction>; sendable: boolean }[], kind: "post" | "match", onRefused?: (id: string, why: string) => void) => {
    let saved: string[];
    if (items.length === 1) {
      const [x] = items;
      const result = await dispatch(updateBankTransaction({ id: x.txn.id, patch: x.patch as BankTxnPatch, version: x.txn.version }));
      if (updateBankTransaction.rejected.match(result)) {
        const why = result.payload?.message ?? "Couldn't save that change.";
        onRefused?.(x.txn.id, why);
        showToast(why, "error");
        return;
      }
      saved = [x.txn.id];
    } else {
      const result = await dispatch(bulkUpdateBankTransactions({ items: items.map((x) => ({ id: x.txn.id, ...(x.patch as BankTxnPatch) })) }));
      if (!bulkUpdateBankTransactions.fulfilled.match(result)) {
        const why = result.payload?.message ?? "Couldn't save those changes.";
        for (const x of items) onRefused?.(x.txn.id, why);
        showToast(why, "error");
        return;
      }
      const { updated, failed } = result.payload;
      for (const f of failed) onRefused?.(f.id, f.error);
      if (failed.length > 0) showToast(`${failed.length} not saved: ${failed[0].error}`, "warning");
      saved = updated.map((t) => t.id);
    }
    refetchSoon();
    const sendable = new Set(items.filter((x) => x.sendable).map((x) => x.txn.id));
    const toSend = saved.filter((id) => sendable.has(id));
    const held = saved.length - toSend.length;
    const blocked = canPost ? ledgerBlock(ledger.reason, ledger.error, provider.name) : `Your role can't send lines to ${provider.name}.`;
    if (blocked) {
      if (saved.length > 0) showToast(`${saved.length} ${kind === "match" ? "matched" : "ready to post"}. ${blocked}`, "info");
      return;
    }
    if (held > 0) showToast(`${held} matched but not sent: post the bill to ${provider.name} first, then send it from Matched.`, "info");
    if (toSend.length > 0) await sendLines(toSend);
  };
  // Money in matched to one customer's invoices: saved and sent as one payment (23 Dec).
  const matchInvoices = (txn: BankTransaction, ref: string) => saveAndSend([{ txn, patch: { status: "matched", matchedInvoiceId: ref }, sendable: true }], "match");
  const postLines = (items: { txn: BankTransaction; patch: Partial<BankTransaction> }[]) =>
    // One popup per click: "Post it anyway?" when nothing is attached, or the batch count (postWarning.ts). A warning, never a block.
    confirmThenPost(
      items,
      { providerName: provider.name, sendsNow: canPost && !ledgerBlock(ledger.reason, ledger.error, provider.name), warnReceipts: features.receiptWarning },
      (d) => confirmDialog(d),
      postCheckedLines,
    );
  const postCheckedLines = async (items: { txn: BankTransaction; patch: Partial<BankTransaction> }[]) => {
    // A vendor in another currency than the bank account would book the line in
    // the wrong currency (Saurabh, 18 Nov: currency must be right): ask first.
    const odd = items.flatMap(({ txn, patch }) => {
      const vendorId = patch.vendorId ?? txn.vendorId;
      const vendor = vendorId ? lookups.vendorById.get(vendorId) : undefined;
      const bankCurrency = lineCurrency(txn, { bankAccounts, named, chart: ledger.accounts, homeCurrency });
      return vendor && currencyMismatch(vendor.currency, bankCurrency) ? [`${vendor.displayName} is in ${vendor.currency}, but ${txn.accountName} is in ${bankCurrency}.`] : [];
    });
    if (odd.length > 0) {
      const ok = await confirmDialog({
        title: "Different currency",
        message: `${odd.slice(0, 3).join(" ")}${odd.length > 3 ? ` (${odd.length - 3} more)` : ""} ${provider.name} may refuse the line or book it in the wrong currency. Post anyway?`,
        confirmLabel: "Post anyway",
      });
      if (!ok) return;
    }
    return saveAndSend(items.map((x) => ({ ...x, sendable: true })), "post");
  };
  // Lines someone entered straight into QuickBooks/Xero leave To review by
  // themselves (lib/bankFeeds/foundInLedger.ts): checked when the page opens,
  // every 5 minutes while it is visible, and after an import.
  const checkLedger = useCallback(async () => {
    if (!qbConnectionId || !canPost || document.visibilityState !== "visible") return;
    const result = await dispatch(checkFoundInLedger());
    if (!checkFoundInLedger.fulfilled.match(result) || result.payload.skipped) return;
    const { linked = 0, possible = 0 } = result.payload;
    if (linked > 0 || possible > 0) dispatch(fetchBankTransactions());
    if (linked > 0) showToast(`${linked} line${linked === 1 ? " was" : "s were"} already entered in ${provider.name}: moved to Matched.`, "info");
  }, [dispatch, qbConnectionId, canPost, provider.name]);
  useEffect(() => {
    if (!qbConnectionId || !canPost) return;
    void checkLedger();
    const timer = window.setInterval(() => void checkLedger(), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [checkLedger, qbConnectionId, canPost]);
  // Smart Suggestions learns from the company's own books (lib/bankFeeds/history.ts):
  // read once, the first time the page opens for the company; the lines
  // reload when new history came in, since their suggestions changed.
  useEffect(() => {
    if (!qbConnectionId || !canPost) return;
    let cancelled = false;
    void (async () => {
      const read = await requestHistoryRead(qbConnectionId);
      // Step 3: new lines and new memory get their meaning vectors.
      const embedded = await requestSimilarSync(qbConnectionId);
      if (!cancelled && (read.imported || embedded > 0)) dispatch(fetchBankTransactions());
    })();
    return () => {
      cancelled = true;
    };
  }, [dispatch, qbConnectionId, canPost]);
  // A suggested transfer: both lines saved as a transfer to each other, then one entry sent (posting.ts marks the other side).
  const postPair = async (pair: TransferPair) => {
    const result = await dispatch(bulkUpdateBankTransactions({ items: pairPatches(pair).map((x) => ({ id: x.id, ...(x.patch as BankTxnPatch) })) }));
    if (!bulkUpdateBankTransactions.fulfilled.match(result)) {
      showToast(result.payload?.message ?? "Couldn't save the transfer.", "error");
      return;
    }
    if (result.payload.failed.length > 0) {
      showToast(`Not saved: ${result.payload.failed[0].error ?? "try again"}`, "error");
      dispatch(fetchBankTransactions());
      return;
    }
    refetchSoon();
    const blocked = canPost ? ledgerBlock(ledger.reason, ledger.error, provider.name) : `Your role can't send lines to ${provider.name}.`;
    if (blocked) showToast(`Both lines marked as a transfer. ${blocked}`, "info");
    else await sendLines([pair.out.id]);
  };
  const refusePair = async (pair: TransferPair) => {
    const result = await dispatch(refuseTransferPair([pair.out.id, pair.in.id]));
    if (refuseTransferPair.fulfilled.match(result)) {
      dispatch(fetchBankTransactions());
      showToast("Both lines stay in To review. ScanTrix won't pair them again.", "info");
    } else showToast(result.payload?.message ?? "Couldn't save that.", "error");
  };
  // A bill's vendor name that is exactly one of the company's vendors counts as confirmed (billPay.ts).
  const vendorIdByName = useMemo(() => {
    const byKey = new Map<string, string | null>();
    for (const v of lookups.vendors) {
      const k = vendorNameKey(v.displayName);
      byKey.set(k, byKey.has(k) ? null : v._id);
    }
    return (name: string) => byKey.get(vendorNameKey(name)) ?? undefined;
  }, [lookups.vendors]);
  const billWaiting = (invoiceId: string): string | null => {
    const r = billReadiness(pendingInvoices.find((i) => i._id === invoiceId), { vendorIdByName });
    return r.ok ? null : r.reason;
  };
  // Match, on one suggested row or the ticked ones (30 Dec). A bill that isn't in QuickBooks/Xero yet is posted
  // first, as the invoice screen would (billPay.ts), one at a time. A row that fails keeps its own reason; the rest go on.
  const [matchingIds, setMatchingIds] = useState<ReadonlySet<string>>(new Set());
  const [matchErrors, setMatchErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const matching = useRef(new Set<string>());
  const acceptMatches = async (all: StrongSuggestion[]) => {
    // A second click while the first still runs does nothing.
    const picked = all.filter((s) => !matching.current.has(s.txn.id));
    if (picked.length === 0) return;
    const ids = picked.map((s) => s.txn.id);
    for (const id of ids) matching.current.add(id);
    setMatchingIds(new Set(matching.current));
    setMatchErrors((prev) => new Map([...prev].filter(([id]) => !ids.includes(id))));
    const refused = (id: string, why: string) => setMatchErrors((prev) => new Map(prev).set(id, why));
    try {
      const canSend = canPost && !ledgerBlock(ledger.reason, ledger.error, provider.name);
      const go: { s: StrongSuggestion; inBooks: boolean }[] = [];
      let billsPosted = 0;
      for (const s of picked) {
        if (s.invoice.billId || !canSend || !features.autoMatch) {
          go.push({ s, inBooks: Boolean(s.invoice.billId) });
          continue;
        }
        const ready = billReadiness(pendingInvoices.find((i) => i._id === s.invoice.id), { vendorIdByName });
        if (!ready.ok) {
          refused(s.txn.id, `Bill waiting in ScanTrix: ${ready.reason} Open it from the paperclip to finish it.`);
          continue;
        }
        const posted = await dispatch(postInvoiceToQuickBooks(ready.payload as Parameters<typeof postInvoiceToQuickBooks>[0]));
        if (postInvoiceToQuickBooks.fulfilled.match(posted)) {
          billsPosted += 1;
          go.push({ s, inBooks: true });
        } else refused(s.txn.id, typeof posted.payload === "string" ? posted.payload : `Couldn't post the bill to ${provider.name}.`);
      }
      if (billsPosted > 0) dispatch(getInvoices());
      if (go.length < picked.length) showToast(`${picked.length - go.length} not matched. The reason is on the line.`, "warning");
      if (go.length > 0) {
        await saveAndSend(
          go.map(({ s, inBooks }) => ({ txn: s.txn, patch: { status: "matched" as const, matchedInvoiceId: s.invoice.id }, sendable: inBooks })),
          "match",
          refused,
        );
      }
    } finally {
      for (const id of ids) matching.current.delete(id);
      setMatchingIds(new Set(matching.current));
    }
  };
  const linkFound = async (id: string, key: string) => {
    const result = await dispatch(linkFoundEntry({ id, key }));
    if (linkFoundEntry.fulfilled.match(result)) showToast(`Linked to the entry in ${provider.name}. Moved to Matched.`, "success");
    else showToast(result.payload?.message ?? "Couldn't link that entry.", "error");
  };
  const unlinkFound = async (id: string) => {
    const result = await dispatch(unlinkFoundEntry(id));
    if (unlinkFoundEntry.fulfilled.match(result)) showToast(`Back in To review. ScanTrix won't link that ${provider.name} entry to this line again.`, "info");
    else showToast(result.payload?.message ?? "Couldn't put that line back.", "error");
  };
  const [openFocus, setOpenFocus] = useState<"match" | "transfer" | "payBill" | undefined>(undefined);
  const openTxn = txns.find((t) => t.id === openId) ?? null;
  // The open line's own money isn't counted against the invoice it is matched to.
  const openCandidates = openTxn ? invoicesLeft(allCandidates, txns, openTxn.id) : candidates;
  // Step 4: a line opened with no suggestion at all asks the AI once (the server
  // keeps the answer, so opening it again sends nothing).
  const askedAi = useRef(new Set<string>());
  useEffect(() => {
    if (!openTxn || !qbConnectionId || !canPost || openTxn.status !== "review" || askedAi.current.has(openTxn.id)) return;
    const s = openTxn.suggestion as { kind?: string | null } | null | undefined;
    if (s?.kind) return;
    askedAi.current.add(openTxn.id);
    void requestAiPick(qbConnectionId, openTxn.id).then((changed) => {
      if (changed) void dispatch(fetchBankTransactions());
    });
  }, [openTxn, qbConnectionId, canPost, dispatch]);

  return (
    <div className="w-full p-[var(--space-md)] sm:p-[var(--space-lg)]">
      <PageHeader
        title="Bank Transactions"
        subtitle="Import bank activity and match it to your bills."
        action={
          noAccess ? undefined : (
            <>
              {canConnect && (
                <Button variant="outline" size="sm" onClick={() => setConnectOpen(true)}>
                  <Landmark size={16} strokeWidth={2.25} />
                  Connect a bank
                </Button>
              )}
              <Button size="sm" onClick={() => setImportOpen(true)}>
                <FileUp size={16} strokeWidth={2.25} />
                Import file
              </Button>
            </>
          )
        }
      />

      {noAccess && (
        <>
          <div role="alert" className="mt-[var(--space-lg)] rounded-md border border-border bg-surface p-[var(--space-lg)] text-body-sm text-content-secondary">
            Bank transactions are for owners, admins and accountants of {active?.name ?? "this company"}. Below are the receipts someone asked you for.
          </div>
          {/* A contributor sees only the paperwork requests addressed to them. */}
          <div className="mt-[var(--space-md)] rounded-lg border border-border bg-surface p-[var(--space-md)]">
            <PaperworkTab />
          </div>
        </>
      )}

      {bankAccounts
        // One warning per bank login, which may hold several accounts.
        .filter((a, i, all) => a.status === "needs_relogin" && all.findIndex((x) => x.itemId === a.itemId) === i)
        .map((a) => (
          <div
            key={a.id}
            role="alert"
            className="mt-[var(--space-md)] flex flex-wrap items-center justify-between gap-[var(--space-sm)] rounded-md border border-status-warning-border bg-status-warning-bg px-[var(--space-md)] py-[var(--space-sm)]"
          >
            <p className="flex min-w-0 items-start gap-[var(--space-xs)] text-body-sm text-status-warning-text">
              <AlertTriangle size={16} strokeWidth={2.25} className="mt-0.5 shrink-0" />
              <span>
                <span className="font-semibold">
                  {a.institutionName} {a.name}
                  {a.mask ? ` ••${a.mask}` : ""}:
                </span>{" "}
                {a.statusDetail ?? "The bank login changed or expired."} New transactions stop until then.
              </span>
            </p>
            {canConnect ? (
              <Button size="sm" onClick={() => setRelogin(a)}>
                Sign in again
              </Button>
            ) : (
              <span className="text-caption font-semibold text-status-warning-text">Ask an owner or admin to sign in again.</span>
            )}
          </div>
        ))}

      {!noAccess && (
        <div className="mt-[var(--space-lg)] overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <div className="border-b border-border bg-page p-[var(--space-md)]">
          <Tabs
            items={[
              { value: "transactions", label: "Transactions", count: accountTxns.filter((t) => tabOf(t) === "review").length },
              { value: "accounts", label: "Connected accounts", count: bankAccounts.length },
              { value: "requests", label: "Paperwork requests", ...(openRequests !== undefined ? { count: openRequests } : {}) },
            ]}
            value={tab}
            onChange={(v) => setTab(v as Tab)}
          />
        </div>

        {tab === "transactions" && cards.length > 0 && <AccountCards cards={cards} value={account} onChange={pickAccount} />}
        {tab === "transactions" ? (
          <TransactionsTab
            txns={accountTxns}
            providerName={provider.name}
            onImportFile={() => setImportOpen(true)}
            onConnect={canConnect ? () => setConnectOpen(true) : undefined}
            onOpen={(id, focus) => {
              setOpenFocus(focus);
              setOpenId(id);
            }}
            onUpdate={patchOne}
            invoices={candidates}
            closedBills={closed}
            onBulkUpdate={patchMany}
            onPost={postLines}
            mode={mode}
            features={features}
            pairs={pairs}
            onPostPair={(p) => void postPair(p)}
            onRefusePair={(p) => void refusePair(p)}
            matchingIds={matchingIds}
            matchErrors={matchErrors}
            billWaiting={billWaiting}
            customers={customers}
            customersStatus={customersStatus}
            onRetryCustomers={retryCustomers}
            onAddCustomer={addCustomer}
            aiPicksOn={settings?.aiPicksServer === "sandbox" || (settings?.aiPicksServer === "allowed" && features.aiPicks)}
            lookups={lookups}
            loading={!bank.transactionsLoaded && bank.transactionsLoading}
            ledger={ledger}
            onAcceptMatches={acceptMatches}
            onUnlinkFound={unlinkFound}
            onSend={canPost ? sendLines : undefined}
            sendingIds={sendingIds}
            bankAccounts={bankAccounts}
            named={named}
            homeCurrency={homeCurrency}
            onRefreshAccounts={canPost ? refreshAccounts : undefined}
            onPaperworkRequested={() => setRequestsKey((k) => k + 1)}
          />
        ) : tab === "requests" ? (
          <div className="p-[var(--space-md)]">
            <PaperworkTab key={requestsKey} onChanged={setOpenRequests} onUploaded={() => dispatch(fetchBankTransactions())} />
          </div>
        ) : (
          <ConnectedAccountsTab
            accounts={bankAccounts}
            glAccounts={glAccounts}
            providerName={provider.name}
            onConnect={() => setConnectOpen(true)}
            canConnect={canConnect}
            onRelogin={setRelogin}
            busyAccountId={bank.busyAccountId}
            onSynced={() => dispatch(fetchBankTransactions())}
            onMapped={() => {
              dispatch(fetchBankTransactions());
              // Steps 3 and 4 for the lines whose old error is gone.
              void requestSimilarSync(qbConnectionId ?? "", { afterImport: true }).then((changed) => {
                if (changed > 0) dispatch(fetchBankTransactions());
              });
            }}
            ledgerAccounts={ledger.accounts}
            named={bank.qbConnectionId === qbConnectionId ? bank.named : []}
          />
        )}
        </div>
      )}

      {bank.unavailableReason && (
        <p className="mt-[var(--space-sm)] text-caption text-content-secondary">
          {bank.unavailableReason === "disabled" ? "Bank feeds are switched off on this server." : "Bank feeds are not set up on this server yet, so banks can't be connected."}
        </p>
      )}

      <ConnectBankModal open={connectOpen} onClose={() => setConnectOpen(false)} onConnected={() => setTab("accounts")} />
      {relogin && (
        <ConnectBankModal
          open
          onClose={() => setRelogin(null)}
          reloginAccountId={relogin.id}
          reloginLabel={`${relogin.institutionName} ${relogin.name}`}
        />
      )}
      {importOpen && (
        <ImportFileModal
          open
          onClose={() => setImportOpen(false)}
          bankAccounts={bankAccounts}
          existing={txns}
          onImport={async (added) => {
            const result = await dispatch(
              importBankCsv({ accountName: added[0]?.accountName ?? "Imported file", rows: added.map((t) => ({ date: t.date, description: t.description, amount: t.amount })) }),
            );
            if (importBankCsv.fulfilled.match(result)) {
              const { added: n, duplicates } = result.payload;
              showToast(`${n} transaction${n === 1 ? "" : "s"} imported${duplicates ? `, ${duplicates} already here` : ""}.`, "success");
              setTab("transactions");
              void checkLedger();
              // After an import the sync always runs (it waits for one already running), so new lines get steps 3 and 4.
              void requestSimilarSync(qbConnectionId ?? "", { afterImport: true }).then((embedded) => {
                if (embedded > 0) dispatch(fetchBankTransactions());
              });
              return true;
            }
            showToast(result.payload?.message ?? "Couldn't save the imported rows.", "error");
            return false;
          }}
        />
      )}
      {openTxn && (
        <TransactionModal
          key={`${openTxn.id}-${openFocus ?? "details"}`}
          txn={openTxn}
          invoices={openCandidates}
          closedBills={closedBills(txns, openCandidates, paidBills)}
          lookups={lookups}
          bankAccounts={bankAccounts}
          initialFocus={openFocus}
          providerName={provider.name}
          onClose={() => setOpenId(null)}
          onUpdate={patchOne}
          onPost={(patch) => postLines([{ txn: openTxn, patch }])}
          onLinkFound={(key) => linkFound(openTxn.id, key)}
          onUnlinkFound={() => unlinkFound(openTxn.id)}
          named={named}
          chart={ledger.accounts}
          homeCurrency={homeCurrency}
          onRefreshAccounts={canPost ? refreshAccounts : undefined}
          customers={customers}
          customersStatus={customersStatus}
          onRetryCustomers={retryCustomers}
          onAddCustomer={addCustomer}
          onMatchInvoices={(ref) => {
            setOpenId(null);
            void matchInvoices(openTxn, ref);
          }}
        />
      )}
    </div>
  );
}
