// SERVER-ONLY. Pull a bank login's new, changed and removed transactions from
// Plaid (/transactions/sync) into bank_transactions.
//
// Rules (plaid.com/docs/transactions/sync-migration/ and research notes):
//   * One sync at a time per item: a lease on the item document, taken with an
//     atomic findOneAndUpdate. A webhook that lands while a sync runs only sets
//     syncRequestedAt, and the running sync goes round once more.
//   * Pages are applied as they arrive, with upserts keyed by Plaid's id, so a
//     restart re-applies harmlessly. The cursor is saved only after the LAST
//     page; on TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION the loop restarts
//     from the cursor it began with.
//   * Pending transactions are skipped. A pending charge can change amount or
//     never post, and nothing should be coded against it. When it posts, Plaid
//     sends it again as a new posted transaction.
//   * Only Plaid-fact fields are written ($set); the user's decision, the
//     suggestion and the posting state are written only when a row is first
//     created ($setOnInsert), so a sync can never overwrite them. The exception
//     is a line already sent to the books: it keeps its values, and a change or
//     removal from the bank is recorded in bankChange instead (L-28).
import { randomUUID } from "node:crypto";

import type { Transaction } from "plaid";

import { openSecret } from "@/lib/inboundEmail/secretBox";

import type { BankFeedsConfig } from "./config";
import type { Db } from "./db";
import { mapPlaidTransaction } from "./plaidMap";
import { PlaidCallError, type PlaidGateway } from "./plaid";
import type { ItemDoc, TxnDoc } from "./schema";
import { logEvent, markItemRemoved, setItemStatus, upsertAccounts } from "./store";
import { refreshSuggestions } from "./suggest";

const LEASE_MS = 120_000;
const MAX_RESTARTS = 3;
const MAX_ROUNDS = 3;

export type SyncOutcome =
  | { status: "synced"; added: number; modified: number; removed: number }
  | { status: "busy" }
  | { status: "login_required"; code: string }
  | { status: "gone" }
  | { status: "failed"; code: string };

/** AAD binds a sealed token to its item, so a token cannot be replayed under another row. */
export function tokenAad(plaidItemId: string): string {
  return `bank-item:${plaidItemId}`;
}

export function openAccessToken(config: BankFeedsConfig, item: Pick<ItemDoc, "sealedAccessToken" | "plaidItemId">): string | null {
  return openSecret(item.sealedAccessToken, config.tokenEncryptionKey, tokenAad(item.plaidItemId));
}

/** True when Plaid confirmed the login is gone (removed now, or already gone there). */
async function removeAtPlaid(gateway: PlaidGateway, token: string): Promise<boolean> {
  try {
    await gateway.removeItem(token);
    return true;
  } catch (error) {
    if (error instanceof PlaidCallError && error.itemGone) return true;
    console.error("[bank] item remove failed", error instanceof PlaidCallError ? error.code : (error as Error)?.message);
    return false;
  }
}

/** Removes a bank login at Plaid, then here. Plaid's "already gone" counts as removed. When Plaid can't be reached or refuses, the login is still hidden and never syncs, but its token is kept so retryRemovals can finish the job (the Item would otherwise stay live and billed). True when Plaid confirmed. */
export async function removeLogin(db: Db, gateway: PlaidGateway, config: BankFeedsConfig, item: ItemDoc): Promise<boolean> {
  const token = openAccessToken(config, item);
  // An unreadable token can never be used, so it is dropped as before.
  const confirmed = token ? await removeAtPlaid(gateway, token) : true;
  await markItemRemoved(db, item._id, { keepToken: !confirmed });
  return confirmed;
}

/** Finishes removals that Plaid didn't confirm (removeLogin). Scoped to one company or one Plaid login. */
export async function retryRemovals(db: Db, gateway: PlaidGateway, config: BankFeedsConfig, scope: { qbConnectionId: string } | { plaidItemId: string }): Promise<number> {
  // Every confirmed removal has sealedAccessToken "removed", so this finds exactly the unconfirmed ones.
  const pending = await db.items.find({ ...scope, removedAt: { $ne: null }, sealedAccessToken: { $ne: "removed" } }).limit(20).toArray();
  let done = 0;
  for (const item of pending) {
    const token = openAccessToken(config, item);
    if (token && !(await removeAtPlaid(gateway, token))) continue;
    await db.items.updateOne({ _id: item._id }, { $set: { sealedAccessToken: "removed", updatedAt: new Date() } });
    done += 1;
  }
  return done;
}

async function takeLease(db: Db, itemId: string): Promise<ItemDoc | null> {
  const now = new Date();
  const item = await db.items.findOneAndUpdate(
    { _id: itemId, removedAt: null, $or: [{ syncLeaseUntil: null }, { syncLeaseUntil: { $lt: now } }] },
    { $set: { syncLeaseUntil: new Date(now.getTime() + LEASE_MS), syncRequestedAt: null, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (item) return item;
  await db.items.updateOne({ _id: itemId, removedAt: null }, { $set: { syncRequestedAt: now } });
  return null;
}

/** Releases the lease; true when a request arrived meanwhile and another round is due. */
async function releaseLease(db: Db, itemId: string): Promise<boolean> {
  const item = await db.items.findOneAndUpdate({ _id: itemId }, { $set: { syncLeaseUntil: null, updatedAt: new Date() } }, { returnDocument: "after" });
  return Boolean(item?.syncRequestedAt);
}

export function accountLabel(institution: string, name: string, mask: string | null): string {
  return `${institution} ${name}${mask ? ` ••${mask}` : ""}`.trim();
}

/** Upserts posted transactions for this item. Returns rows written. */
async function applyTransactions(db: Db, item: ItemDoc, txns: Transaction[]): Promise<number> {
  const posted = txns.filter((t) => !t.pending).map(mapPlaidTransaction);
  if (posted.length === 0) return 0;
  // Only accounts still shown: a line for an account the user disconnected is dropped.
  const accounts = await db.accounts.find({ itemId: item._id, removedAt: null, plaidAccountId: { $in: [...new Set(posted.map((p) => p.plaidAccountId))] } }).toArray();
  const byPlaidId = new Map(accounts.map((a) => [a.plaidAccountId, a]));
  // L-28: a line already sent (or being sent) keeps its values; a real change is flagged instead.
  const sentRows = await db.txns
    .find({ plaidTransactionId: { $in: posted.map((p) => p.plaidTransactionId) }, postingStatus: { $in: ["posted", "processing"] } }, { projection: { plaidTransactionId: 1, amountCents: 1, date: 1 } })
    .toArray();
  const sent = new Map(sentRows.map((t) => [t.plaidTransactionId as string, t]));
  const now = new Date();
  const ops = [];
  for (const p of posted) {
    const account = byPlaidId.get(p.plaidAccountId);
    if (!account) continue;
    const was = sent.get(p.plaidTransactionId);
    if (was) {
      if (was.amountCents !== p.amountCents || was.date !== p.date) {
        ops.push({ updateOne: { filter: { plaidTransactionId: p.plaidTransactionId }, update: { $set: { bankChange: { kind: "modified" as const, amountCents: p.amountCents, date: p.date, at: now }, updatedAt: now } } } });
      }
      continue;
    }
    const facts: Partial<TxnDoc> = {
      qbConnectionId: item.qbConnectionId,
      accountId: account._id,
      accountLabel: accountLabel(item.institutionName, account.name, account.mask),
      date: p.date,
      authorizedDate: p.authorizedDate,
      description: p.description,
      merchantName: p.merchantName,
      merchantEntityId: p.merchantEntityId,
      counterpartyName: p.counterpartyName,
      counterpartyType: p.counterpartyType,
      logoUrl: p.logoUrl,
      website: p.website,
      amountCents: p.amountCents,
      currency: p.currency,
      categoryPrimary: p.categoryPrimary,
      categoryDetailed: p.categoryDetailed,
      categoryConfidence: p.categoryConfidence,
      paymentChannel: p.paymentChannel,
      checkNumber: p.checkNumber,
      removedAt: null,
      updatedAt: now,
    };
    ops.push({
      updateOne: {
        filter: { plaidTransactionId: p.plaidTransactionId },
        update: {
          $set: facts,
          $setOnInsert: {
            _id: randomUUID(),
            source: "plaid" as const,
            plaidTransactionId: p.plaidTransactionId,
            status: "review" as const,
            matchedInvoiceId: null,
            transferAccountId: null,
            transferLabel: null,
            glAccountId: null,
            taxCodeId: null,
            vendorId: null,
            payee: null,
            decidedBy: null,
            decidedAt: null,
            payeeKey: null,
            suggestion: null,
            postingStatus: null,
            posting: null,
            version: 1,
            createdAt: now,
          },
        },
        upsert: true,
      },
    });
  }
  if (ops.length === 0) return 0;
  const r = await db.txns.bulkWrite(ops, { ordered: false });
  return r.upsertedCount + r.matchedCount;
}

async function applyRemoved(db: Db, item: ItemDoc, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const now = new Date();
  // L-28: a line already sent to the books stays shown and is flagged instead of hidden.
  await db.txns.updateMany(
    { plaidTransactionId: { $in: ids }, qbConnectionId: item.qbConnectionId, removedAt: null, postingStatus: { $in: ["posted", "processing"] } },
    { $set: { bankChange: { kind: "removed", amountCents: null, date: null, at: now }, updatedAt: now } },
  );
  const r = await db.txns.updateMany(
    { plaidTransactionId: { $in: ids }, qbConnectionId: item.qbConnectionId, removedAt: null, postingStatus: { $nin: ["posted", "processing"] } },
    { $set: { removedAt: now, updatedAt: now } },
  );
  return r.modifiedCount;
}

/** One full pass: all pages from the saved cursor to has_more=false. */
async function syncPass(db: Db, gateway: PlaidGateway, item: ItemDoc, accessToken: string) {
  const startCursor = item.syncCursor;
  for (let attempt = 0; ; attempt += 1) {
    let cursor = startCursor;
    let added = 0;
    let modified = 0;
    let removed = 0;
    try {
      for (;;) {
        const page = await gateway.syncTransactions(accessToken, cursor);
        if (page.accounts.length > 0) await upsertAccounts(db, item, page.accounts);
        added += await applyTransactions(db, item, page.added);
        modified += await applyTransactions(db, item, page.modified);
        removed += await applyRemoved(db, item, page.removed.map((r) => r.transaction_id));
        cursor = page.nextCursor;
        if (!page.hasMore) break;
      }
      const recovered = item.status === "login_required" || item.status === "error";
      await db.items.updateOne(
        { _id: item._id },
        {
          $set: {
            syncCursor: cursor,
            lastSyncedAt: new Date(),
            lastSyncError: null,
            errorCode: null,
            updatedAt: new Date(),
            ...(recovered ? { status: "active" as const } : {}),
          },
        },
      );
      return { added, modified, removed };
    } catch (error) {
      if (error instanceof PlaidCallError && error.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" && attempt < MAX_RESTARTS) continue;
      throw error;
    }
  }
}

export async function syncItem(db: Db, gateway: PlaidGateway, config: BankFeedsConfig, itemId: string, actor = "system"): Promise<SyncOutcome> {
  let item = await takeLease(db, itemId);
  if (!item) return { status: "busy" };
  const accessToken = openAccessToken(config, item);
  if (!accessToken) {
    await releaseLease(db, itemId);
    await setItemStatus(db, itemId, "error", "TOKEN_UNREADABLE");
    return { status: "failed", code: "TOKEN_UNREADABLE" };
  }

  const totals = { added: 0, modified: 0, removed: 0 };
  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const pass = await syncPass(db, gateway, item, accessToken);
      totals.added += pass.added;
      totals.modified += pass.modified;
      totals.removed += pass.removed;
      const again = await releaseLease(db, itemId);
      if (!again) break;
      const next = await takeLease(db, itemId);
      if (!next) break;
      item = next;
    }
  } catch (error) {
    await releaseLease(db, itemId);
    if (error instanceof PlaidCallError) {
      if (error.needsRelogin) {
        await setItemStatus(db, itemId, error.code === "PENDING_DISCONNECT" ? "pending_disconnect" : "login_required", error.code);
        await logEvent(db, { qbConnectionId: item.qbConnectionId, itemId, actor, action: "sync.login_required", detail: { code: error.code } });
        return { status: "login_required", code: error.code };
      }
      if (error.itemGone) {
        await setItemStatus(db, itemId, "revoked", error.code);
        return { status: "gone" };
      }
      await db.items.updateOne({ _id: itemId }, { $set: { lastSyncError: error.code, updatedAt: new Date() } });
      return { status: "failed", code: error.code };
    }
    throw error;
  }

  if (totals.added + totals.modified + totals.removed > 0) {
    await logEvent(db, { qbConnectionId: item.qbConnectionId, itemId, actor, action: "sync", detail: totals });
    // New lines get their suggestions (and Autopilot coding) straight away.
    await refreshSuggestions(db, item.qbConnectionId);
  }
  return { status: "synced", ...totals };
}

/** A login not synced for this long is synced when the bank page asks (syncDueItems). */
export const SYNC_DUE_MS = 15 * 60_000;

export interface SyncDueOutcome {
  checked: number;
  synced: number;
  added: number;
  webhooksSet: number;
}

/**
 * New bank lines without "Sync now" (Saurabh, 24 Nov). Plaid's webhook brings
 * them when this server's webhook address is set (PLAID_WEBHOOK_URL or the
 * site address) and the login knows it; this is the safety net, called by the
 * bank page when it opens and every few minutes while it is open:
 *   - a login connected before the webhook address was set is pointed at it
 *     once (Plaid /item/webhook/update), so later lines come by webhook;
 *   - a login not synced for 15 minutes is synced now.
 * Only this company's logins; one sync at a time per login (syncItem's lease).
 */
export async function syncDueItems(db: Db, gateway: PlaidGateway, config: BankFeedsConfig, qbConnectionId: string, now = Date.now()): Promise<SyncDueOutcome> {
  const out: SyncDueOutcome = { checked: 0, synced: 0, added: 0, webhooksSet: 0 };
  await retryRemovals(db, gateway, config, { qbConnectionId }).catch((e) => console.error("[bank] remove retry", (e as Error)?.message));
  const items = await db.items.find({ qbConnectionId, removedAt: null, status: { $in: ["active", "pending_expiration"] } }).toArray();
  for (const item of items) {
    out.checked += 1;
    if (config.webhookUrl && item.webhookUrl !== config.webhookUrl && gateway.updateWebhook) {
      const token = openAccessToken(config, item);
      if (token) {
        try {
          await gateway.updateWebhook(token, config.webhookUrl);
          await db.items.updateOne({ _id: item._id, qbConnectionId }, { $set: { webhookUrl: config.webhookUrl, updatedAt: new Date() } });
          out.webhooksSet += 1;
        } catch (error) {
          // Not fatal: the timed sync below still brings the lines.
          console.error("[bank] webhook update", error instanceof PlaidCallError ? error.code : (error as Error)?.message);
        }
      }
    }
    const last = item.lastSyncedAt ? new Date(item.lastSyncedAt).getTime() : 0;
    if (now - last < SYNC_DUE_MS) continue;
    const result = await syncItem(db, gateway, config, item._id, "auto");
    if (result.status === "synced") {
      out.synced += 1;
      out.added += result.added;
    }
  }
  return out;
}
