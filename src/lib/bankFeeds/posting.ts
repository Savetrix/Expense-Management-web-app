// SERVER-ONLY. "Send to QuickBooks/Xero": turns decided bank lines into
// entries in the accounting software, each exactly once.
//
//   ready    → expense (money out) or deposit (money in), with its vendor, GL and tax
//   matched  → payment of the bill, which must already be in QuickBooks/Xero
//   transfer → transfer between the two mapped accounts; the other side's
//              bank line is marked as posted by the same entry
//
// Exactly once: a line is claimed (postingStatus "processing") before the
// call, so two clicks or two tabs can't send it twice. Each call carries an
// idempotency key stored on the line. After a definite refusal (nothing was
// created) the next attempt gets a new key; after an unclear failure
// (timeout, 5xx) the key is kept, so QuickBooks/Xero answer a retry with the
// entry they already made instead of making a second one.
import { tidyBankText } from "@/lib/bankText";
import type { Db } from "./db";
import { readLists } from "./companyLists";
import { ledgerAccountFor } from "./ledgerMappings";
import { invoiceClaims, LedgerError, parseLedgerInvoiceRef, type LedgerAccount, type LedgerAdapter, type LedgerContext, type OpenInvoice, type PostedEntry, type Posting } from "./ledger/types";
import type { PostingRecord, TxnDoc } from "./schema";
import { logEvent } from "./store";
import { toView, type BankTransactionView } from "./transactions";

export interface PostingServices {
  ledger: LedgerContext;
  adapter: LedgerAdapter;
  /** ScanTrix vendor id → QuickBooks/Xero vendor id. */
  vendorIds(): Promise<Map<string, string>>;
  /** Tax code id → rate in percent. */
  taxRates(): Promise<Map<string, number>>;
  /** The matched bill as it is in QuickBooks/Xero, or null when it isn't posted there yet. */
  bill(invoiceId: string): Promise<{ billId: string; vendorId: string } | null>;
  /** The customer invoices open in QuickBooks/Xero right now: read again for every payment, just before it is sent. */
  openInvoices?(): Promise<OpenInvoice[]>;
  /** A fresh access token after QuickBooks/Xero refused the current one. */
  renewLedger?(): Promise<LedgerContext>;
  /**
   * True when every expense or deposit line needs a tax code: QuickBooks
   * outside the US refuses a line without one ("Make sure all your
   * transactions have a GST/HST rate before you save"). Xero falls back to the
   * account's default tax rate, so it doesn't.
   */
  taxRequired?(): Promise<boolean>;
}

export interface PostOutcome {
  id: string;
  ok: boolean;
  error?: string;
  code?: string;
  transaction?: BankTransactionView;
}

export const MAX_POST_BATCH = 100;
/** A "processing" claim older than this is from a crashed run and may be taken over (same key). */
const STALE_CLAIM_MS = 10 * 60_000;
const POSTABLE: TxnDoc["status"][] = ["ready", "matched", "transfer"];
/** These stop the whole batch: every other line would fail the same way. */
const BATCH_STOPPERS = new Set(["reconnect", "scope", "permission", "not_configured", "rate_limit"]);
const DAY_MS = 86_400_000;

const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

class LineRefused extends Error {}

const money = (cents: number) => (cents / 100).toFixed(2);
const nameOf = (svc: PostingServices) => (svc.ledger.provider === "xero" ? "Xero" : "QuickBooks");

/**
 * What one customer payment pays, checked against the invoices open now (23 Dec):
 *   every invoice is still open, from the one customer, in the bank account's currency;
 *   several invoices: the bank amount pays what is left of them, to the cent;
 *   one invoice: a part payment (the person confirmed it on screen), never more than is owed.
 * One invoice can be paid by several lines (30 Dec). The caller has already
 * claimed its line, and the other lines are read BEFORE the balances: a payment
 * going out at the same moment is counted there, a finished one in the balance.
 */
async function invoicesToPay(
  db: Db,
  svc: PostingServices,
  txn: TxnDoc,
  currency: string | null,
  bankName: string,
): Promise<{ invoiceId: string; amount: number }[]> {
  const name = nameOf(svc);
  const amountCents = Math.abs(txn.amountCents);
  const ref = parseLedgerInvoiceRef(txn.matchedInvoiceId) as NonNullable<ReturnType<typeof parseLedgerInvoiceRef>>;
  if (!svc.openInvoices) {
    if (ref.invoiceIds.length > 1) throw new LineRefused(`The invoices couldn't be checked in ${name}. Try again in a few minutes.`);
    return [{ invoiceId: ref.invoiceIds[0], amount: amountCents / 100 }];
  }
  const others = await db.txns
    .find({ qbConnectionId: txn.qbConnectionId, _id: { $ne: txn._id }, status: "matched", matchedInvoiceId: { $regex: "^ledgerinv:" }, postingStatus: { $ne: "posted" }, removedAt: null })
    .toArray();
  const claims = (rows: TxnDoc[]) => invoiceClaims(rows.map((o) => ({ ref: o.matchedInvoiceId, cents: o.amountCents })));
  // Being sent now, or sent with no clear answer: this money may already be on its way.
  const onItsWay = claims(others.filter((o) => o.postingStatus === "processing" || o.posting?.uncertain));
  const planned = claims(others);
  const open = new Map((await svc.openInvoices()).map((i) => [i.invoiceId, i]));
  const picked = ref.invoiceIds.map((id) => open.get(id));
  if (picked.some((i) => !i)) throw new LineRefused(`An invoice on this match is paid already, or isn't open in ${name} any more. Undo the match and pick again.`);
  const invoices = picked as OpenInvoice[];
  if (invoices.some((i) => i.customerId !== ref.customerId)) throw new LineRefused("All the invoices in one payment must be from the same customer. Undo the match and pick again.");
  const other = currency ? invoices.find((i) => i.currency && i.currency.toUpperCase() !== currency) : undefined;
  if (other) {
    throw new LineRefused(
      `Invoice ${other.number ? `#${other.number} ` : ""}is in ${other.currency?.toUpperCase()}, but "${bankName}" is in ${currency}. A payment into this account is in ${currency}, so it can't pay that invoice. Record it in ${name}.`,
    );
  }
  const left = (taken: Map<string, number>) => invoices.map((i) => Math.max(0, Math.round(i.balance * 100) - (taken.get(i.invoiceId) ?? 0)));
  const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);
  const owed = left(onItsWay);
  const total = sum(owed);
  if (invoices.length > 1) {
    // The screen offers what is left after the other matched lines, sent or not.
    const offered = left(planned);
    if (sum(offered) === amountCents && offered.every((c) => c > 0)) return invoices.map((i, n) => ({ invoiceId: i.invoiceId, amount: offered[n] / 100 }));
    if (total !== amountCents) throw new LineRefused(`The ${invoices.length} invoices add up to ${money(total)}, but this line is ${money(amountCents)}. Pick invoices that add up to the bank amount.`);
    return invoices.map((i, n) => ({ invoiceId: i.invoiceId, amount: owed[n] / 100 }));
  }
  if (amountCents > total) {
    if (total < Math.round(invoices[0].balance * 100)) {
      throw new LineRefused(`Another payment on invoice${invoices[0].number ? ` #${invoices[0].number}` : ""} is still being sent, or had no clear answer from ${name}. Finish that one first, then send this line again.`);
    }
    throw new LineRefused(`This line is ${money(amountCents)}, more than the ${money(total)} still owed on invoice${invoices[0].number ? ` #${invoices[0].number}` : ""}. Record it in ${name}, or pick more invoices from this customer.`);
  }
  return [{ invoiceId: invoices[0].invoiceId, amount: amountCents / 100 }];
}

/**
 * The customer payment an earlier send of this line made, when that send got no
 * clear answer: the same amount into the same account on the same day, and no
 * other line's entry. It explains why the invoice has nothing left to pay.
 */
async function earlierPayment(db: Db, svc: PostingServices, txn: TxnDoc, bankAccountId: string): Promise<PostedEntry | null> {
  const made = (await svc.adapter.entriesBetween(svc.ledger, txn.date, txn.date)).filter((e) => e.entity === "Payment" && e.accountId === bankAccountId && e.amountCents === txn.amountCents);
  for (const e of made) {
    if (!(await db.txns.findOne({ qbConnectionId: txn.qbConnectionId, "posting.externalId": e.id }, { projection: { _id: 1 } }))) return { externalId: e.id, url: e.url };
  }
  return null;
}

async function buildPosting(db: Db, svc: PostingServices, chart: Map<string, LedgerAccount>, txn: TxnDoc): Promise<Posting> {
  const name = nameOf(svc);
  const amount = Math.abs(txn.amountCents) / 100;
  if (amount === 0) throw new LineRefused("A line of 0.00 can't be sent.");
  const memo = tidyBankText(txn.description || txn.merchantName) || "Bank line";

  const bank = await ledgerAccountFor(db, txn.qbConnectionId, { accountId: txn.accountId, label: txn.accountLabel });
  if (!bank) throw new LineRefused(`Choose which bank account in ${name} "${txn.accountLabel}" posts to (Connected accounts).`);
  const bankAcct = chart.get(bank.id);
  if (!bankAcct || (bankAcct.kind !== "bank" && bankAcct.kind !== "card")) {
    throw new LineRefused(`"${bank.name}" isn't a bank or card account in ${name} any more. Map "${txn.accountLabel}" again.`);
  }
  const bankAccount = { id: bank.id, isCard: bankAcct.kind === "card" };
  const currency = bankAcct.currency?.toUpperCase() ?? null;
  // A line from a connected bank carries its real currency. Booked to an account
  // in another currency, the amount would be taken as that currency (a 500 USD
  // card line mapped to a CAD card on the sandbox, 22 Nov). Imported files take
  // the mapped account's currency, so this only applies to bank-feed lines.
  const lineCurrency = txn.plaidTransactionId ? txn.currency?.toUpperCase() : null;
  const accountCurrency = bankAcct.currency?.toUpperCase();
  if (lineCurrency && accountCurrency && lineCurrency !== accountCurrency) {
    throw new LineRefused(`This line is in ${lineCurrency}, but "${bankAcct.name}" in ${name} is in ${accountCurrency}. Map "${txn.accountLabel}" to a ${lineCurrency} account in ${name} (Connected accounts).`);
  }

  if (txn.status === "transfer") {
    const other = await ledgerAccountFor(db, txn.qbConnectionId, { accountId: txn.transferAccountId, label: txn.transferLabel });
    if (!other) throw new LineRefused(`Choose which account in ${name} "${txn.transferLabel ?? "the other account"}" is (Connected accounts).`);
    if (other.id === bank.id) throw new LineRefused("Both sides of this transfer map to the same account.");
    return txn.amountCents < 0
      ? { kind: "transfer", date: txn.date, amount, memo, fromAccountId: bank.id, toAccountId: other.id }
      : { kind: "transfer", date: txn.date, amount, memo, fromAccountId: other.id, toAccountId: bank.id };
  }

  if (txn.status === "matched" && txn.amountCents > 0) {
    // Money in pays a customer's invoice (#55, 21 Dec): a customer payment, never a bill payment.
    const invoice = parseLedgerInvoiceRef(txn.matchedInvoiceId);
    if (!invoice) throw new LineRefused("Money coming in pays a customer invoice, not a bill. Undo the match and pick the invoice.");
    if (bankAccount.isCard) throw new LineRefused(`A customer payment can't go into a card account in ${name}. Map "${txn.accountLabel}" to a bank account.`);
    // `invoices` is filled in by postLines once the line is claimed (invoicesToPay).
    return { kind: "customerPayment", date: txn.date, amount, memo, currency, bankAccount, customerId: invoice.customerId, invoices: [] };
  }

  if (txn.status === "matched") {
    if (!txn.matchedInvoiceId) throw new LineRefused("Pick the bill this line paid.");
    const bill = await svc.bill(txn.matchedInvoiceId);
    if (!bill) throw new LineRefused(`The matched bill isn't in ${name} yet. Post the bill first, then send this payment.`);
    return { kind: "billPayment", date: txn.date, amount, memo, currency, bankAccount, vendorId: bill.vendorId, billId: bill.billId };
  }

  // ready
  if (!txn.glAccountId) throw new LineRefused("Pick a GL account first.");
  // QuickBooks allows one foreign currency per entry: an account in a third
  // currency (neither the bank account's nor the home currency) can't be used (21 Dec).
  const gl = chart.get(txn.glAccountId);
  const glCurrency = gl?.currency?.toUpperCase();
  const home = (await readLists(db, txn.qbConnectionId))?.homeCurrency?.toUpperCase();
  if (gl && glCurrency && currency && home && glCurrency !== currency && glCurrency !== home) {
    const allowed = currency === home ? currency : `${currency} or ${home}`;
    throw new LineRefused(`"${gl.name}" is in ${glCurrency}, but this line's bank account "${bankAcct.name}" is in ${currency}. ${name} allows only one foreign currency on an entry, so pick an account in ${allowed}.`);
  }
  if (!txn.taxCodeId && (await svc.taxRequired?.())) throw new LineRefused(`Pick a tax code. ${name} needs one on every line for a company outside the US.`);
  let vendorId: string | null = null;
  if (txn.vendorId) {
    vendorId = (await svc.vendorIds()).get(txn.vendorId) ?? null;
    if (!vendorId) throw new LineRefused(`This line's vendor isn't in ${name} any more. Pick the vendor again.`);
  }
  const taxRate = txn.taxCodeId ? ((await svc.taxRates()).get(txn.taxCodeId) ?? null) : null;
  const base = { date: txn.date, amount, memo, currency, bankAccount, vendorId, glAccountId: txn.glAccountId, taxCodeId: txn.taxCodeId, taxRate };
  // A customer can be the payee either way (Vendor / Customer, 23 Dec), as in QuickBooks.
  return txn.amountCents < 0 ? { kind: "expense", ...base, customerId: txn.customerId ?? null } : { kind: "deposit", ...base, customerId: txn.customerId ?? null };
}

/**
 * The exchange rate an entry in a foreign currency needs (30 Dec: a USD bill
 * payment was refused without one), read from QuickBooks for the entry's date.
 * An entry in the home currency is left exactly as it is. No rate = not sent:
 * a guessed one would put the wrong amount in the books.
 */
async function withExchangeRate(db: Db, svc: PostingServices, qbConnectionId: string, posting: Posting): Promise<Posting> {
  const currency = posting.currency?.toUpperCase();
  if (!currency || posting.kind === "transfer" || !svc.adapter.exchangeRate) return posting;
  const home = ((await readLists(db, qbConnectionId))?.homeCurrency ?? (await svc.adapter.companyInfo?.(svc.ledger))?.homeCurrency)?.toUpperCase();
  // Home currency unknown: sent as before, and QuickBooks itself refuses it if it is foreign.
  if (!home || home === currency) return posting;
  const rate = await svc.adapter.exchangeRate(svc.ledger, currency, posting.date).catch((error) => {
    if (error instanceof LedgerError && error.code === "validation") return null;
    throw error;
  });
  if (!rate) throw new LineRefused(`QuickBooks has no exchange rate from ${currency} to ${home} for ${posting.date}, so nothing was sent. Add the rate in QuickBooks (Currencies), then try again.`);
  return { ...posting, exchangeRate: rate };
}

/** The other side of a transfer: same amount the other way, a few days apart, pointing back at this account. */
function counterpartFilter(txn: TxnDoc) {
  return {
    qbConnectionId: txn.qbConnectionId,
    removedAt: null,
    status: "transfer" as const,
    _id: { $ne: txn._id },
    amountCents: -txn.amountCents,
    $or: [{ transferLabel: txn.accountLabel }, ...(txn.transferLabel ? [{ accountLabel: txn.transferLabel }] : []), ...(txn.accountId ? [{ transferAccountId: txn.accountId }] : [])],
  };
}

async function findCounterpart(db: Db, txn: TxnDoc, posted: boolean): Promise<TxnDoc | null> {
  const rows = await db.txns
    .find({ ...counterpartFilter(txn), ...(posted ? { postingStatus: "posted" as const } : { postingStatus: { $in: [null, "failed" as const] } }) })
    .limit(20)
    .toArray();
  return rows.filter((r) => days(r.date, txn.date) <= 5).sort((a, b) => days(a.date, txn.date) - days(b.date, txn.date))[0] ?? null;
}

/** Takes the line for this run, or returns null when someone else holds it. */
async function claim(db: Db, txn: TxnDoc, userId: string, provider: string, kind: Posting["kind"]): Promise<TxnDoc | null> {
  const prev = txn.posting;
  // A new key only after a definite refusal; an unclear failure keeps it.
  const attempt = !prev ? 1 : prev.error && !prev.uncertain ? prev.attempt + 1 : prev.attempt;
  const now = new Date();
  const record: PostingRecord = {
    provider,
    kind,
    idempotencyKey: `sx-${txn._id}-${attempt}`,
    attempt,
    externalId: null,
    url: null,
    viaTransactionId: null,
    error: null,
    uncertain: false,
    startedAt: now,
    postedAt: null,
    postedBy: userId,
  };
  return db.txns.findOneAndUpdate(
    {
      _id: txn._id,
      qbConnectionId: txn.qbConnectionId,
      version: txn.version,
      $or: [{ postingStatus: null }, { postingStatus: "failed" }, { postingStatus: "processing", "posting.startedAt": { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    { $set: { postingStatus: "processing", posting: record, updatedAt: now }, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
}

async function finish(db: Db, id: string, set: Partial<TxnDoc> & Record<string, unknown>): Promise<TxnDoc | null> {
  return db.txns.findOneAndUpdate({ _id: id }, { $set: { ...set, updatedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: "after" });
}

export async function postLines(db: Db, svc: PostingServices, args: { qbConnectionId: string; ids: string[]; userId: string }): Promise<PostOutcome[]> {
  const ids = [...new Set(args.ids)].slice(0, MAX_POST_BATCH);
  const out: PostOutcome[] = [];
  let chart: Map<string, LedgerAccount> | null = null;
  let stopped: { error: string; code: string } | null = null;

  for (const id of ids) {
    if (stopped) {
      out.push({ id, ok: false, ...stopped });
      continue;
    }
    const txn = await db.txns.findOne({ _id: id, qbConnectionId: args.qbConnectionId, removedAt: null });
    if (!txn) {
      out.push({ id, ok: false, error: "That transaction isn't here any more." });
      continue;
    }
    if (txn.postingStatus === "posted") {
      out.push({ id, ok: true, transaction: toView(txn) });
      continue;
    }
    if (!POSTABLE.includes(txn.status)) {
      out.push({ id, ok: false, error: "Only lines that are ready to post, matched or marked as a transfer can be sent." });
      continue;
    }

    // An earlier send with no clear answer: its entry may exist, so its key is kept.
    const unclear = txn.postingStatus === "processing" || Boolean(txn.posting?.uncertain);
    let asked = false;
    try {
      chart ??= new Map((await svc.adapter.listAccounts(svc.ledger)).map((a) => [a.id, a]));

      // The other side of this transfer already made the entry: link to it.
      if (txn.status === "transfer") {
        const done = await findCounterpart(db, txn, true);
        if (done?.posting && !done.posting.viaTransactionId) {
          const claimed = await claim(db, txn, args.userId, svc.ledger.provider, "transfer");
          if (!claimed) {
            out.push({ id, ok: false, error: "This line is being sent from another tab." });
            continue;
          }
          const linked = await finish(db, id, {
            postingStatus: "posted",
            posting: { ...(claimed.posting as PostingRecord), externalId: done.posting.externalId, url: done.posting.url, viaTransactionId: done._id, postedAt: new Date() },
          });
          await logEvent(db, { qbConnectionId: args.qbConnectionId, actor: args.userId, action: "bank.posted", transactionId: id, detail: { kind: "transfer", via: done._id, externalId: done.posting.externalId } });
          out.push({ id, ok: true, transaction: linked ? toView(linked) : undefined });
          continue;
        }
      }

      const posting = await withExchangeRate(db, svc, args.qbConnectionId, await buildPosting(db, svc, chart, txn));
      const claimed = await claim(db, txn, args.userId, svc.ledger.provider, posting.kind);
      if (!claimed) {
        out.push({ id, ok: false, error: "This line changed or is being sent from another tab. Refresh and try again." });
        continue;
      }
      const key = (claimed.posting as PostingRecord).idempotencyKey;

      let entry: PostedEntry | null = null;
      if (posting.kind === "customerPayment") {
        try {
          posting.invoices = await invoicesToPay(db, svc, txn, posting.currency ?? null, chart.get(posting.bankAccount.id)?.name ?? txn.accountLabel);
        } catch (error) {
          entry = error instanceof LineRefused && unclear ? await earlierPayment(db, svc, txn, posting.bankAccount.id) : null;
          if (!entry) throw error;
        }
      }
      asked = true;
      try {
        entry ??= await svc.adapter.post(svc.ledger, posting, key);
      } catch (error) {
        // QuickBooks/Xero refused the token itself (nothing was created): renew once, same key.
        if (error instanceof LedgerError && error.code === "reconnect" && svc.renewLedger) {
          svc.ledger = await svc.renewLedger();
          svc.renewLedger = undefined;
          entry = await svc.adapter.post(svc.ledger, posting, key);
        } else throw error;
      }

      const saved = await finish(db, id, {
        postingStatus: "posted",
        posting: { ...(claimed.posting as PostingRecord), externalId: entry.externalId, url: entry.url, postedAt: new Date() },
      });
      await logEvent(db, {
        qbConnectionId: args.qbConnectionId,
        actor: args.userId,
        action: "bank.posted",
        transactionId: id,
        detail: { kind: posting.kind, provider: svc.ledger.provider, externalId: entry.externalId, amount: posting.amount },
      });
      out.push({ id, ok: true, transaction: saved ? toView(saved) : undefined });

      // One transfer entry covers both bank lines: mark the other side too.
      if (posting.kind === "transfer") {
        const other = await findCounterpart(db, txn, false);
        if (other) {
          const otherClaim = await claim(db, other, args.userId, svc.ledger.provider, "transfer");
          if (otherClaim) {
            await finish(db, other._id, {
              postingStatus: "posted",
              posting: { ...(otherClaim.posting as PostingRecord), externalId: entry.externalId, url: entry.url, viaTransactionId: id, postedAt: new Date() },
            });
            await logEvent(db, { qbConnectionId: args.qbConnectionId, actor: args.userId, action: "bank.posted", transactionId: other._id, detail: { kind: "transfer", via: id, externalId: entry.externalId } });
          }
        }
      }
    } catch (error) {
      const refused = error instanceof LineRefused;
      const ledger = error instanceof LedgerError ? error : null;
      const message = refused || ledger ? (error as Error).message : "Something went wrong while sending. Try again.";
      if (!refused) console.error("[bank] post", ledger ? `${ledger.code} ${ledger.outcome}` : (error as Error)?.message);
      // A claimed line records the failure; "uncertain" keeps its key for the retry.
      const current = await db.txns.findOne({ _id: id });
      if (current?.postingStatus === "processing") {
        await finish(db, id, {
          postingStatus: "failed",
          // Stopped before the provider was asked: only an earlier send can still be unclear.
          posting: { ...(current.posting as PostingRecord), error: message, uncertain: asked ? !ledger || ledger.outcome === "unknown" : unclear },
        });
        await logEvent(db, { qbConnectionId: args.qbConnectionId, actor: args.userId, action: "bank.post_failed", transactionId: id, detail: { error: message, code: ledger?.code ?? null } });
      } else if (refused && current && current.postingStatus !== "posted") {
        // Refused before anything was sent: keep the reason on the line so the
        // row can say why. An earlier unclear attempt keeps its key and flag.
        const prev = current.posting;
        await finish(db, id, {
          postingStatus: "failed",
          posting: {
            provider: svc.ledger.provider,
            kind: prev?.kind ?? (current.status === "matched" ? (current.amountCents > 0 ? "customerPayment" : "billPayment") : current.status === "transfer" ? "transfer" : current.amountCents < 0 ? "expense" : "deposit"),
            idempotencyKey: prev?.idempotencyKey ?? "",
            attempt: prev?.attempt ?? 0,
            externalId: null,
            url: null,
            viaTransactionId: null,
            error: message,
            uncertain: prev?.uncertain ?? false,
            startedAt: prev?.startedAt ?? new Date(),
            postedAt: null,
            postedBy: args.userId,
          },
        });
      }
      const after = await db.txns.findOne({ _id: id });
      out.push({ id, ok: false, error: message, code: ledger?.code, transaction: after ? toView(after) : undefined });
      if (ledger && BATCH_STOPPERS.has(ledger.code)) stopped = { error: message, code: ledger.code };
    }
  }
  return out;
}
