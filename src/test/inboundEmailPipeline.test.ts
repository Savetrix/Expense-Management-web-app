// Tests for the parts of inbound-email ingestion that actually run: the
// credential seal, the reconstructed authentication verdicts, the idempotency
// claim, the SSRF boundary, and the pipeline end to end against fakes.
//
// The pure decision logic is covered in inboundEmail.test.ts. What matters here
// is the wiring — and specifically the three places where getting it wrong costs
// real money: a duplicate bill in QuickBooks, an invoice created for the wrong
// company, and an invoice silently lost.
//
// Run with: npm test
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, it } from "node:test";

import { deriveAuthResults, parseAuthenticationResults, parseReceivedSpf } from "../lib/inboundEmail/authResults";
import { parseEncryptionKey, type InboundEmailConfig } from "../lib/inboundEmail/config";
import { extractInvoiceId, ServiceAccountAuthority, uploadNeverSent, type CreatorCheck, type IngestAuthority } from "../lib/inboundEmail/ingest";
import { processInboundEvent } from "../lib/inboundEmail/pipeline";
import { checkDownloadUrl, fetchReceivedEmail, splitRepeatedHeader, type ResendAttachmentMeta } from "../lib/inboundEmail/providers/resendClient";
import { openSecret, sealSecret, secretsEqual } from "../lib/inboundEmail/secretBox";
import { evaluateScan, parseVerdict, readScanVerdicts } from "../lib/inboundEmail/scanVerdict";
import {
  __paths,
  __setInboundBlobIoForTests,
  claimMessage,
  createAlias,
  readAlias,
  InboundWriteConflictError,
  readMessage,
  readUserRecord,
  releaseClaim,
  saveMessage,
  type AliasRecord,
  type InboundBlobIo,
  type MessageRecord,
  type WritePrecondition,
} from "../lib/inboundEmail/store";
import { hashAliasLocalPart } from "../lib/inboundEmail/alias";
import { publicAlias } from "../lib/inboundEmail/apiAuth";
import { classifyRejection } from "../lib/inboundEmail/idempotency";
import { InboundTransientError } from "../lib/inboundEmail/types";
import type { NormalizedInboundEvent } from "../lib/inboundEmail/types";

// ==============================
// IN-MEMORY BLOB STORE
// ==============================

/**
 * Emulates the two preconditions the real adapter relies on: create-only
 * (allowOverwrite:false) and If-Match. Without both, the idempotency tests below
 * would pass against a store that cannot actually provide the guarantee.
 */
function memoryIo(): InboundBlobIo & { dump: () => Map<string, string> } {
  const files = new Map<string, { text: string; etag: string }>();
  let counter = 0;

  return {
    async read(pathname) {
      const hit = files.get(pathname);
      return hit ? { text: hit.text, etag: hit.etag } : null;
    },
    async write(pathname: string, text: string, precondition: WritePrecondition) {
      const current = files.get(pathname);
      if (precondition.kind === "create" && current) throw new InboundWriteConflictError();
      if (precondition.kind === "match") {
        if (!current || current.etag !== precondition.etag) throw new InboundWriteConflictError();
      }
      counter += 1;
      files.set(pathname, { text, etag: `"etag-${counter}"` });
    },
    async remove(pathname) {
      files.delete(pathname);
    },
    async list(prefix) {
      return [...files.keys()].filter((key) => key.startsWith(prefix));
    },
    dump: () => new Map([...files].map(([key, value]) => [key, value.text])),
  };
}


/** A record as it would look after an attempt that died `agoMs` ago. */
async function plantStaleRecord(
  io: InboundBlobIo,
  record: MessageRecord,
  agoMs = 10 * 60 * 1000,
): Promise<void> {
  const stale = { ...record, updatedAt: new Date(Date.now() - agoMs).toISOString() };
  await io.write(__paths.messagePath(record.providerEventId), JSON.stringify(stale), { kind: "none" });
}

const KEY = randomBytes(32);

// ==============================
// SECRET BOX
// ==============================

describe("sealed refresh token", () => {
  it("round-trips under the right key and alias", () => {
    const sealed = sealSecret("refresh-abc", KEY, "alias-hash-1");
    assert.notEqual(sealed, "refresh-abc");
    assert.equal(openSecret(sealed, KEY, "alias-hash-1"), "refresh-abc");
  });

  it("produces a different ciphertext every time, so the IV is never reused", () => {
    const a = sealSecret("refresh-abc", KEY, "alias-hash-1");
    const b = sealSecret("refresh-abc", KEY, "alias-hash-1");
    assert.notEqual(a, b);
    assert.equal(openSecret(a, KEY, "alias-hash-1"), openSecret(b, KEY, "alias-hash-1"));
  });

  it("REFUSES a ciphertext moved to a different alias", () => {
    // The whole point of binding the alias hash as AAD: someone with write
    // access to the store must not be able to point company A's address at
    // company B's stored credential.
    const sealed = sealSecret("refresh-abc", KEY, "alias-A");
    assert.equal(openSecret(sealed, KEY, "alias-B"), null);
  });

  it("refuses the wrong key", () => {
    const sealed = sealSecret("refresh-abc", KEY, "alias-A");
    assert.equal(openSecret(sealed, randomBytes(32), "alias-A"), null);
  });

  it("refuses tampered bytes rather than returning attacker-chosen plaintext", () => {
    const sealed = sealSecret("refresh-abc", KEY, "alias-A");
    const parts = sealed.split(".");
    // Flip a character in the ciphertext segment.
    const flipped = parts[3][0] === "A" ? "B" : "A";
    parts[3] = flipped + parts[3].slice(1);
    assert.equal(openSecret(parts.join("."), KEY, "alias-A"), null);
  });

  it("refuses malformed input without throwing", () => {
    for (const bad of ["", "v1", "v1.a.b", "v2.a.b.c", "garbage"]) {
      assert.doesNotThrow(() => openSecret(bad, KEY, "alias-A"));
      assert.equal(openSecret(bad, KEY, "alias-A"), null);
    }
  });

  it("accepts a 32-byte key as hex or base64 and rejects a short one", () => {
    const raw = randomBytes(32);
    assert.deepEqual(parseEncryptionKey(raw.toString("hex")), raw);
    assert.deepEqual(parseEncryptionKey(raw.toString("base64")), raw);
    // A short key would silently weaken AES-256; it must be a config error.
    assert.equal(parseEncryptionKey(randomBytes(16).toString("base64")), null);
    assert.equal(parseEncryptionKey(""), null);
    assert.equal(parseEncryptionKey(undefined), null);
  });

  it("compares secrets without leaking length through an exception", () => {
    assert.equal(secretsEqual("abc", "abc"), true);
    assert.equal(secretsEqual("abc", "abcd"), false);
    assert.equal(secretsEqual(null, null), true);
    assert.equal(secretsEqual("abc", null), false);
  });
});

// ==============================
// AUTHENTICATION RESULTS
// ==============================

describe("authentication verdicts reconstructed from headers", () => {
  it("parses a normal Authentication-Results header", () => {
    const parsed = parseAuthenticationResults(
      "mx.resend.com; spf=pass smtp.mailfrom=savetrix.com; dkim=pass header.d=savetrix.com; dmarc=pass",
    );
    assert.equal(parsed.authservId, "mx.resend.com");
    assert.deepEqual(parsed.results, { spf: "pass", dkim: "pass", dmarc: "pass" });
    assert.equal(parsed.stated, true);
  });

  it("is not fooled by semicolons or '=' inside comments and quoted strings", () => {
    const parsed = parseAuthenticationResults(
      'mx.resend.com; dkim=fail (bad signature; dmarc=pass) header.i="a=b; dmarc=pass"; spf=fail',
    );
    // The dmarc=pass hiding in a comment and a quoted string must not count.
    assert.equal(parsed.results.dmarc, "none");
    assert.equal(parsed.results.dkim, "fail");
    assert.equal(parsed.results.spf, "fail");
  });

  it("lets any passing DKIM signature win over a failing one", () => {
    // Multiple signatures are normal (one per signing domain); a later fail
    // must not demote an earlier pass.
    const parsed = parseAuthenticationResults("x; dkim=pass header.d=a.com; dkim=fail header.d=b.com");
    assert.equal(parsed.results.dkim, "pass");
  });

  it("treats a DKIM temperror as an absence, not a forgery", () => {
    // Rejecting legitimate mail during somebody else's DNS outage is the wrong
    // failure direction.
    const parsed = parseAuthenticationResults("x; dkim=temperror");
    assert.equal(parsed.results.dkim, "neutral");
  });

  it("maps softfail and permerror to fail", () => {
    assert.equal(parseAuthenticationResults("x; spf=softfail").results.spf, "fail");
    assert.equal(parseAuthenticationResults("x; spf=permerror").results.spf, "fail");
  });

  it("collects each pass with the identity it vouched for", () => {
    const parsed = parseAuthenticationResults(
      "mx; dkim=pass header.i=@a.com; dkim=fail header.d=b.com; dmarc=pass header.from=a.com; spf=pass smtp.mailfrom=x@a.com",
    );
    assert.deepEqual(parsed.passes, [
      { method: "dkim", domain: "a.com", mailbox: null },
      { method: "dmarc", domain: "a.com", mailbox: null },
      { method: "spf", domain: "a.com", mailbox: "x@a.com" },
    ]);
    assert.deepEqual(parseAuthenticationResults('mx; dkim=pass header.i="x@a.com"').passes, [
      { method: "dkim", domain: null, mailbox: null },
    ]);
    assert.deepEqual(parseAuthenticationResults("mx; spf=pass smtp.mailfrom=a.com").passes, [
      { method: "spf", domain: "a.com", mailbox: null },
    ]);
  });

  it("reads the SES form's envelope-from as the SPF identity", () => {
    const parsed = parseAuthenticationResults(
      "amazonses.com; spf=pass (spfCheck: x) client-ip=1.2.3.4; envelope-from=x@d.com; helo=h; dkim=pass header.i=@d.com; dmarc=pass header.from=d.com",
    );
    assert.deepEqual(parsed.passes, [
      { method: "spf", domain: "d.com", mailbox: "x@d.com" },
      { method: "dkim", domain: "d.com", mailbox: null },
      { method: "dmarc", domain: "d.com", mailbox: null },
    ]);
  });

  it("does not take an envelope-from that follows another method", () => {
    const parsed = parseAuthenticationResults("mx; spf=pass; dkim=pass header.d=a.com; envelope-from=x@b.com");
    assert.deepEqual(parsed.passes[0], { method: "spf", domain: null, mailbox: null });
  });

  it("unfolds a folded header", () => {
    const parsed = parseAuthenticationResults("mx.resend.com;\r\n  spf=pass;\r\n\tdkim=pass");
    assert.deepEqual(
      { spf: parsed.results.spf, dkim: parsed.results.dkim },
      { spf: "pass", dkim: "pass" },
    );
  });

  it("reads the older Received-SPF header", () => {
    assert.equal(parseReceivedSpf("pass (domain of savetrix.com designates 1.2.3.4)"), "pass");
    assert.equal(parseReceivedSpf("fail (bad)"), "fail");
  });

  it("reports absent when no authentication header arrived at all", () => {
    const derived = deriveAuthResults({ from: "a@b.com" });
    assert.equal(derived.missing, true);
    assert.equal(derived.diagnostics.trust, "absent");
    assert.equal(derived.diagnostics.authenticationResults, null);
  });

  it("reports advisory — never verified — when no authserv-id is pinned", () => {
    // Resend collapses duplicate headers into one object entry, so without a
    // pin we genuinely cannot prove who wrote this. Saying so is the honest
    // answer; silently calling it trustworthy is not.
    const derived = deriveAuthResults({
      "Authentication-Results": "mx.resend.com; dmarc=pass",
    });
    assert.equal(derived.diagnostics.trust, "advisory");
    assert.equal(derived.results.dmarc, "pass");
    assert.equal(derived.missing, false);
  });

  it("believes a header whose authserv-id matches the pin", () => {
    const derived = deriveAuthResults(
      { "Authentication-Results": "mx.resend.com; dmarc=pass" },
      { expectedAuthservId: "mx.resend.com" },
    );
    assert.equal(derived.diagnostics.trust, "verified");
    assert.equal(derived.missing, false);
  });

  it("REFUSES a forged header when a pin is configured", () => {
    // This is the attack: a forwarded message carrying the original sender's
    // own `Authentication-Results: ...; dmarc=pass`. With a pin set, it is not
    // our provider's header, so it buys nothing.
    const derived = deriveAuthResults(
      { "Authentication-Results": "evil.example; dmarc=pass; dkim=pass; spf=pass" },
      { expectedAuthservId: "mx.resend.com" },
    );
    assert.equal(derived.diagnostics.trust, "rejected");
    // Crucially reported as MISSING, not as a pass.
    assert.equal(derived.missing, true);
    assert.equal(derived.results.dmarc, "none");
  });

  it("picks the pinned header out of an array of several", () => {
    const derived = deriveAuthResults(
      {
        "Authentication-Results": [
          "evil.example; dmarc=pass",
          "mx.resend.com; dmarc=fail",
        ],
      },
      { expectedAuthservId: "mx.resend.com" },
    );
    assert.equal(derived.diagnostics.trust, "verified");
    assert.equal(derived.results.dmarc, "fail");
  });

  it("reads a header that arrived as one string holding a JSON list (Microsoft 365 senders)", () => {
    // The real header from 17 Nov 2026: a forward from Outlook, rejected as
    // "header did not match the pinned server id" with authserv-id ["",""].
    const listed = JSON.stringify([
      "amazonses.com; spf=pass (spfCheck: domain of worklinks.ca designates 52.101.56.140 as permitted sender) client-ip=52.101.56.140; envelope-from=someone@worklinks.ca; helo=BN1PR04CU002.outbound.protection.outlook.com; dkim=pass header.i=@pendylum.onmicrosoft.com; dmarc=pass header.from=worklinks.ca;",
      "mx.microsoft.com 1; dkim=none (message not signed) header.d=none;dmarc=none action=none header.from=worklinks.ca;",
    ]);
    const derived = deriveAuthResults({ "Authentication-Results": listed }, { expectedAuthservId: "amazonses.com" });
    assert.equal(derived.diagnostics.trust, "verified");
    assert.equal(derived.diagnostics.authservId, "amazonses.com");
    assert.deepEqual(derived.results, { spf: "pass", dkim: "pass", dmarc: "pass" });
    assert.equal(derived.missing, false);
  });

  it("still refuses a listed header when none of its entries is the pinned server's", () => {
    const listed = JSON.stringify(["evil.example; dmarc=pass; dkim=pass; spf=pass", "mx.microsoft.com 1; dmarc=pass"]);
    const derived = deriveAuthResults({ "Authentication-Results": listed }, { expectedAuthservId: "amazonses.com" });
    assert.equal(derived.diagnostics.trust, "rejected");
    assert.equal(derived.missing, true);
  });

  it("keeps a value that only looks like a list as it came", () => {
    const derived = deriveAuthResults({ "Authentication-Results": "[mx; dmarc=pass]" });
    assert.equal(derived.results.dmarc, "pass");
  });

  it("fills an unstated SPF verdict from Received-SPF but never overrules one", () => {
    const filled = deriveAuthResults({
      "Authentication-Results": "mx; dkim=pass",
      "Received-SPF": "pass (designates)",
    });
    assert.equal(filled.results.spf, "pass");

    const kept = deriveAuthResults({
      "Authentication-Results": "mx; spf=fail",
      "Received-SPF": "pass (designates)",
    });
    assert.equal(kept.results.spf, "fail");
  });

  it("surfaces Return-Path for use as the envelope sender", () => {
    const derived = deriveAuthResults({ "Return-Path": "<bounce@savetrix.com>" });
    assert.equal(derived.diagnostics.returnPath, "<bounce@savetrix.com>");
  });

  it("reads headers case-insensitively", () => {
    const derived = deriveAuthResults({ "AUTHENTICATION-RESULTS": "mx; dmarc=pass" });
    assert.equal(derived.results.dmarc, "pass");
  });
});

// ==============================
// PROVIDER MALWARE SCAN
// ==============================

describe("provider scan verdicts", () => {
  it("reads the SES headers Resend actually sends", () => {
    // These header names are taken from a real forwarded invoice, not a guess.
    const v = readScanVerdicts({
      "X-SES-Virus-Verdict": "PASS",
      "X-SES-Spam-Verdict": "GRAY",
    });
    assert.deepEqual(v, { virus: "pass", spam: "gray" });
  });

  it("reads them case-insensitively", () => {
    assert.equal(readScanVerdicts({ "x-ses-virus-verdict": "FAIL" }).virus, "fail");
  });

  it("REFUSES a message the provider flagged as a virus", () => {
    const decision = evaluateScan({ virus: "fail", spam: "pass" });
    assert.equal(decision.accept, false);
    if (!decision.accept) assert.equal(decision.reason, "malware_detected");
  });

  it("accepts when no verdict is present, by default", () => {
    // Deliberate. Defaulting to reject would break every message the moment a
    // provider stopped sending the header — the same mistake the design's
    // email-auth default made, which had to be reversed after it broke the
    // first live test.
    assert.equal(evaluateScan({ virus: "unknown", spam: "unknown" }).accept, true);
  });

  it("can be made strict where a deployment wants that", () => {
    const decision = evaluateScan({ virus: "unknown", spam: "pass" }, { requireVirusVerdict: true });
    assert.equal(decision.accept, false);
  });

  it("does NOT reject spam by default", () => {
    // An invoice forwarded from a noisy mailbox trips spam heuristics easily,
    // and silently discarding a real invoice is worse than importing a junk one
    // a human rejects at review.
    assert.equal(evaluateScan({ virus: "pass", spam: "fail" }).accept, true);
    assert.equal(evaluateScan({ virus: "pass", spam: "fail" }, { rejectSpam: true }).accept, false);
  });

  it("never guesses an unrecognised verdict either way", () => {
    assert.equal(parseVerdict("something-new"), "unknown");
    assert.equal(parseVerdict(null), "unknown");
    assert.equal(parseVerdict("PROCESSING"), "processing");
  });
});

// ==============================
// SSRF BOUNDARY
// ==============================

describe("attachment download URL allow-list", () => {
  it("accepts the provider's CDN host", () => {
    const check = checkDownloadUrl(
      "https://inbound-cdn.resend.com/em_1/attachments/att_1?signature=abc",
    );
    assert.equal(check.ok, true);
  });

  it("rejects any other host, however public", () => {
    for (const url of [
      "https://evil.example/att",
      "https://resend.com.evil.example/att",
      "https://notresend.com/att",
    ]) {
      const check = checkDownloadUrl(url);
      assert.equal(check.ok, false, url);
      if (!check.ok) assert.equal(check.reason, "host-not-allowed");
    }
  });

  it("rejects internal and link-local addresses", () => {
    for (const host of [
      "http://169.254.169.254/latest/meta-data",
      "https://127.0.0.1/att",
      "https://localhost/att",
      "https://10.0.0.5/att",
      "https://192.168.1.1/att",
      "https://172.16.0.1/att",
      "https://[::ffff:169.254.169.254]/att",
    ]) {
      assert.equal(checkDownloadUrl(host).ok, false, host);
    }
  });

  it("rejects plain http, which would expose the signed token in transit", () => {
    const check = checkDownloadUrl("http://inbound-cdn.resend.com/att");
    assert.equal(check.ok, false);
    if (!check.ok) assert.equal(check.reason, "non-https");
  });

  it("rejects a malformed URL without throwing", () => {
    assert.doesNotThrow(() => checkDownloadUrl("not a url"));
    assert.equal(checkDownloadUrl("not a url").ok, false);
  });
});

// ==============================
// INVOICE ID EXTRACTION
// ==============================

describe("reading the invoice id out of the upload response", () => {
  it("finds it in each shape the API is known to use", () => {
    assert.equal(extractInvoiceId({ data: { invoice: { _id: "inv_1" } } }), "inv_1");
    assert.equal(extractInvoiceId({ data: { invoices: [{ _id: "inv_2" }] } }), "inv_2");
    assert.equal(extractInvoiceId({ data: { _id: "inv_3" } }), "inv_3");
    assert.equal(extractInvoiceId({ invoice: { id: "inv_4" } }), "inv_4");
    assert.equal(extractInvoiceId({ _id: "inv_5" }), "inv_5");
  });

  it("returns null rather than inventing an id", () => {
    // The upload still succeeded; we just cannot name the invoice.
    assert.equal(extractInvoiceId({ success: true }), null);
    assert.equal(extractInvoiceId(null), null);
    assert.equal(extractInvoiceId("nope"), null);
  });
});

// ==============================
// IDEMPOTENCY CLAIM
// ==============================

const seedMessage = (overrides: Partial<MessageRecord> = {}): MessageRecord => ({
  version: 1,
  provider: "resend",
  providerEventId: "msg_1",
  providerEmailId: "em_1",
  rfcMessageId: null,
  correlationId: "inb_test",
  aliasHash: null,
  userId: null,
  qbConnectionId: null,
  senderEmail: null,
  subjectRedacted: null,
  receivedAt: "2026-08-14T10:00:00.000Z",
  status: "received",
  rejectionCode: null,
  detail: null,
  attempts: 1,
  attachments: [],
  authDiagnostics: null,
  createdAt: "2026-08-14T10:00:00.000Z",
  updatedAt: "2026-08-14T10:00:00.000Z",
  completedAt: null,
  ...overrides,
});

describe("claiming a webhook delivery", () => {
  let io: InboundBlobIo;
  beforeEach(() => {
    io = memoryIo();
    __setInboundBlobIoForTests(io);
  });

  it("claims an unseen delivery", async () => {
    const outcome = await claimMessage(seedMessage());
    assert.equal(outcome.kind, "claimed");
  });

  it("treats a redelivery of FINISHED work as a duplicate", async () => {
    await claimMessage(seedMessage());
    await saveMessage(seedMessage({ status: "completed" }));
    const again = await claimMessage(seedMessage());
    assert.equal(again.kind, "duplicate");
  });

  it("RESUMES a redelivery whose previous attempt DIED", async () => {
    // Treating "a record exists" as "already done" would silently drop every
    // invoice whose first attempt died half-way — exactly the case the
    // provider's 8 retries exist to recover.
    await claimMessage(seedMessage());
    await plantStaleRecord(io, seedMessage({ status: "processing", attempts: 1 }));
    const again = await claimMessage(seedMessage());
    assert.equal(again.kind, "claimed");
    if (again.kind === "claimed") assert.equal(again.record.attempts, 2);
  });

  it("counts attempts across successive dead attempts", async () => {
    await claimMessage(seedMessage());
    for (let i = 0; i < 3; i += 1) {
      const current = await readMessage("msg_1");
      await plantStaleRecord(io, current!);
      await claimMessage(seedMessage());
    }
    const record = await readMessage("msg_1");
    assert.equal(record?.attempts, 4);
  });

  it("REFUSES to resume a delivery another execution is working on", async () => {
    // The duplicate-bill scenario: our processing outlasts the provider's
    // webhook timeout, it retries, and two executions upload the same
    // attachments in parallel. The second must back off, not resume.
    await claimMessage(seedMessage());
    // A live execution: marked in-flight and recently alive.
    await saveMessage(seedMessage({ status: "processing", inFlight: true }));

    const again = await claimMessage(seedMessage());
    assert.equal(again.kind, "in_progress");
  });

  it("lets the next retry straight in once we have stopped working", async () => {
    // We return 503 the moment we stop, and the provider can retry within
    // seconds. Making it wait out the whole lease would waste retries, so
    // stopping releases the claim explicitly.
    await claimMessage(seedMessage());
    await releaseClaim(seedMessage({ status: "processing", inFlight: true }));

    const again = await claimMessage(seedMessage());
    assert.equal(again.kind, "claimed");
  });

  it("treats every terminal status as settled", async () => {
    for (const status of ["completed", "partially_completed", "rejected", "dead_lettered"] as const) {
      io = memoryIo();
      __setInboundBlobIoForTests(io);
      await claimMessage(seedMessage());
      await saveMessage(seedMessage({ status }));
      const again = await claimMessage(seedMessage());
      assert.equal(again.kind, "duplicate", status);
    }
  });
});

// ==============================
// PIPELINE END TO END
// ==============================

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(40_000, 0x20)]);
const PNG_TINY = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(2_000, 0x01),
]);

const ALIAS_LOCAL = "acme-corp-7k2m9x";
const ALIAS_HASH = hashAliasLocalPart(ALIAS_LOCAL);

function aliasRecord(overrides: Partial<AliasRecord> = {}): AliasRecord {
  return {
    version: 1,
    tokenHash: ALIAS_HASH,
    localPart: ALIAS_LOCAL,
    receivingAddress: `${ALIAS_LOCAL}@invoice.scantrix.ai`,
    userId: "user_1",
    ownerEmail: "nikhil@savetrix.com",
    additionalSenders: [],
    qbConnectionId: "qb_acme",
    companyName: "Acme Corp",
    companySlug: "acme-corp",
    active: true,
    rotationVersion: 1,
    sealedRefreshToken: sealSecret("refresh-abc", KEY, ALIAS_HASH),
    createdAt: "2026-08-01T00:00:00.000Z",
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function config(overrides: Partial<InboundEmailConfig> = {}): InboundEmailConfig {
  return {
    enabled: true,
    provider: "resend",
    domain: "invoice.scantrix.ai",
    providerApiKey: "re_test",
    webhookSigningSecret: "whsec_test",
    toleranceSeconds: 300,
    requireEmailAuth: false,
    // Explicit, so the suite does not inherit whatever .env.local happens to say.
    // Pinned: since C-06 an unpinned header authenticates no sender.
    expectedAuthservId: "mx.resend.com",
    limits: { maxAttachments: 10, maxFileBytes: 15 * 1024 * 1024, maxTotalBytes: 40 * 1024 * 1024 },
    retentionDays: 30,
    tokenEncryptionKey: KEY,
    serviceEmail: "invoices@example.com",
    servicePassword: "service-secret",
    ...overrides,
  };
}

function event(overrides: Partial<NormalizedInboundEvent> = {}): NormalizedInboundEvent {
  return {
    provider: "resend",
    providerEventId: "msg_1",
    providerEmailId: "em_1",
    rfcMessageId: "<x@y>",
    receivedAt: new Date("2026-08-14T10:00:00.000Z"),
    envelopeSender: null,
    from: "nikhil@savetrix.com",
    sender: null,
    returnPath: null,
    recipients: [`${ALIAS_LOCAL}@invoice.scantrix.ai`],
    receivedFor: [`${ALIAS_LOCAL}@invoice.scantrix.ai`],
    subject: "FW: Invoice 123",
    authResults: { spf: "none", dkim: "none", dmarc: "none" },
    attachments: [],
    providerMetadata: {},
    ...overrides,
  };
}

/** A pinned header that authenticates the default owner by every method. */
export const AUTH_OK =
  "mx.resend.com; spf=pass smtp.mailfrom=savetrix.com; dkim=pass header.d=savetrix.com; dmarc=pass header.from=savetrix.com";

interface FakeOptions {
  /** What the FETCHED message reports as From. Defaults to the authorized owner. */
  fetchedFrom?: string;
  headers?: Record<string, string | string[]>;
  metas?: ResendAttachmentMeta[];
  bytes?: Record<string, Buffer>;
  uploadResults?: Array<{
    ok: boolean;
    transient?: boolean;
    unknown?: boolean;
    invoiceId?: string;
    detail?: string;
    message?: string;
  }>;
  acquireFails?: "unauthorized" | "transient";
  fetchThrows?: boolean | "permanent";
  listThrows?: "transient" | "permanent";
  downloadTransient?: boolean;
  /** What the roster re-check of the alias's creator reports (H-06). */
  creator?: CreatorCheck;
}

function fakes(options: FakeOptions = {}) {
  const uploads: Array<{ filename: string; qbId: string; bytes: number }> = [];
  const creatorCalls: Array<[string, string, string]> = [];
  let uploadIndex = 0;

  const metas: ResendAttachmentMeta[] =
    options.metas ??
    [
      {
        id: "att_1",
        filename: "invoice.pdf",
        contentType: "application/pdf",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: PDF.length,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_1?sig=a",
        expiresAt: null,
      },
    ];

  const bytes = options.bytes ?? { att_1: PDF };

  const authority: IngestAuthority = {
    async acquire() {
      if (options.acquireFails === "unauthorized") {
        return { ok: false, reason: "unauthorized", detail: "login-401" };
      }
      if (options.acquireFails === "transient") {
        return { ok: false, reason: "transient", detail: "login-503" };
      }
      return { ok: true, accessToken: "service-access-xyz" };
    },
    async creatorManages(qbConnectionId, userId, accessToken) {
      creatorCalls.push([qbConnectionId, userId, accessToken]);
      return options.creator ?? { ok: true, manages: true };
    },
    async uploadInvoice(file, _token, qbConnectionId) {
      uploads.push({ filename: file.filename, qbId: qbConnectionId, bytes: file.bytes.length });
      const planned = options.uploadResults?.[uploadIndex];
      uploadIndex += 1;
      if (!planned || planned.ok) {
        return { ok: true, invoiceId: planned?.invoiceId ?? `inv_${uploadIndex}` };
      }
      if (planned.unknown) {
        return { ok: false, transient: false, unknown: true, detail: "upload-outcome-unknown", message: null };
      }
      return {
        ok: false,
        transient: planned.transient ?? false,
        detail: planned.detail ?? "upload-500",
        message: planned.message ?? null,
      };
    },
  };

  const provider = {
    async fetchEmail() {
      if (options.fetchThrows === "permanent") throw new Error("resend-permanent-401");
      if (options.fetchThrows) throw new InboundTransientError("resend-503");
      return {
        id: "em_1",
        from: options.fetchedFrom ?? "nikhil@savetrix.com",
        to: [],
        cc: [],
        receivedFor: [`${ALIAS_LOCAL}@invoice.scantrix.ai`],
        subject: "FW: Invoice 123",
        messageId: "<x@y>",
        createdAt: null,
        headers: options.headers ?? { "Return-Path": "<nikhil@savetrix.com>", "Authentication-Results": AUTH_OK },
        attachments: [],
      };
    },
    async listAttachments() {
      if (options.listThrows === "permanent") throw new Error("resend-permanent-404");
      if (options.listThrows) throw new InboundTransientError("resend-503");
      return metas;
    },
    async download(url: string) {
      if (options.downloadTransient) {
        return { ok: false as const, reason: "download-403", transient: true };
      }
      const id = metas.find((meta) => meta.downloadUrl === url)?.id ?? "";
      const found = bytes[id];
      return found
        ? { ok: true as const, bytes: found }
        : { ok: false as const, reason: "download-404", transient: false };
    },
  };

  return { authority, provider: provider as never, uploads, creatorCalls };
}

describe("inbound pipeline", () => {
  let io: InboundBlobIo;
  beforeEach(async () => {
    io = memoryIo();
    __setInboundBlobIoForTests(io);
    await createAlias(aliasRecord());
  });

  it("ingests a forwarded invoice into the alias's company", async () => {
    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(result.kind, "done");
    if (result.kind === "done") {
      assert.equal(result.status, "completed");
      assert.equal(result.invoiceCount, 1);
    }
    assert.equal(uploads.length, 1);
    // The alias — not the sender, not a default — chose the company.
    assert.equal(uploads[0].qbId, "qb_acme");
    assert.equal(uploads[0].filename, "invoice.pdf");
  });

  it("records the invoice id and the auth diagnostics on the message", async () => {
    const { authority, provider } = fakes({
      headers: {
        "Return-Path": "<nikhil@savetrix.com>",
        "Authentication-Results": "mx.resend.com; dmarc=pass",
      },
    });
    await processInboundEvent(event(), { config: config(), authority, provider });

    const record = await readMessage("msg_1");
    assert.equal(record?.status, "completed");
    assert.equal(record?.attachments[0].status, "completed");
    assert.equal(record?.attachments[0].invoiceId, "inv_1");
    // The diagnostics are the whole reason the settings panel can explain itself.
    assert.equal(record?.authDiagnostics?.trust, "verified");
    assert.equal(record?.authDiagnostics?.authservId, "mx.resend.com");
  });

  it("rejects an address we do not own", async () => {
    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(
      event({
        receivedFor: ["someone-else-abc123@invoice.scantrix.ai"],
        recipients: ["someone-else-abc123@invoice.scantrix.ai"],
      }),
      { config: config(), authority, provider },
    );
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "unknown_alias");
    assert.equal(uploads.length, 0);
  });

  it("gives a malformed address the SAME answer as an unknown one", async () => {
    // Otherwise the endpoint becomes an oracle for which addresses exist.
    const { authority, provider } = fakes();
    const result = await processInboundEvent(
      event({ receivedFor: ["!!!@invoice.scantrix.ai"], recipients: ["!!!@invoice.scantrix.ai"] }),
      { config: config(), authority, provider },
    );
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "unknown_alias");
  });

  it("rejects a sender who is not on the alias's allow-list", async () => {
    const { authority, provider, uploads } = fakes({
      headers: { "Return-Path": "<attacker@evil.com>" },
      fetchedFrom: "attacker@evil.com",
    });
    const result = await processInboundEvent(event({ from: "attacker@evil.com" }), {
      config: config(),
      authority,
      provider,
    });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "sender_not_registered");
    assert.equal(uploads.length, 0);
  });

  it("is not fooled by a display name that impersonates the owner", async () => {
    const { authority, provider, uploads } = fakes({
      headers: { "Return-Path": '"nikhil@savetrix.com" <attacker@evil.com>' },
      fetchedFrom: '"Nikhil Savetrix" <attacker@evil.com>',
    });
    const result = await processInboundEvent(
      event({ from: '"Nikhil Savetrix" <attacker@evil.com>' }),
      { config: config(), authority, provider },
    );
    assert.equal(result.kind, "rejected");
    assert.equal(uploads.length, 0);
  });

  it("accepts an authorized From when Return-Path was rewritten by a gateway", async () => {
    // Corporate gateways, relays and mailing lists routinely rewrite
    // Return-Path to a bounce handler. Taking Return-Path in preference to From
    // meant comparing `bounces+123@gateway.example` against the allow-list and
    // refusing an accountant whose From was perfectly correct.
    const { authority, provider, uploads } = fakes({
      headers: {
        "Return-Path": "<bounces+7f3a2@mail-gateway.example>",
        "Authentication-Results": "mx.resend.com; dmarc=pass; dkim=pass; spf=pass",
      },
      fetchedFrom: "nikhil@savetrix.com",
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "done");
    assert.equal(uploads.length, 1);
  });

  it("still rejects when NEITHER Return-Path nor From is authorized", async () => {
    const { authority, provider, uploads } = fakes({
      headers: { "Return-Path": "<bounces@gateway.example>" },
      fetchedFrom: "attacker@evil.com",
    });
    const result = await processInboundEvent(event({ from: "attacker@evil.com" }), {
      config: config(),
      authority,
      provider,
    });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "sender_not_registered");
    assert.equal(uploads.length, 0);
  });

  it("accepts an explicitly added additional sender", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord({ additionalSenders: ["colleague@savetrix.com"] }));
    const { authority, provider, uploads } = fakes({
      headers: { "Return-Path": "<colleague@savetrix.com>", "Authentication-Results": AUTH_OK },
    });
    const result = await processInboundEvent(event({ from: "colleague@savetrix.com" }), {
      config: config(),
      authority,
      provider,
    });
    assert.equal(result.kind, "done");
    assert.equal(uploads.length, 1);
  });

  it("matches a sender whose mail client rewrote the local-part case", async () => {
    const { authority, provider } = fakes({
      headers: { "Return-Path": "<Nikhil@Savetrix.com>", "Authentication-Results": AUTH_OK },
    });
    const result = await processInboundEvent(event({ from: "Nikhil@Savetrix.com" }), {
      config: config(),
      authority,
      provider,
    });
    assert.equal(result.kind, "done");
  });

  it("rejects a revoked alias as unknown", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord({ active: false, sealedRefreshToken: null }));
    const { authority, provider } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "unknown_alias");
  });

  it("refuses an auto-reply before it reaches the decision table", async () => {
    const { authority, provider, uploads } = fakes({
      headers: { "Auto-Submitted": "auto-replied", "Return-Path": "<nikhil@savetrix.com>" },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "automated_message");
    assert.equal(uploads.length, 0);
  });

  it("rejects when auth results are absent and strict mode is on", async () => {
    const { authority, provider } = fakes({ headers: { "Return-Path": "<nikhil@savetrix.com>" } });
    const result = await processInboundEvent(event(), {
      config: config({ requireEmailAuth: true }),
      authority,
      provider,
    });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "authentication_failed");
  });

  it("rejects when auth results are absent, even with strict mode off", async () => {
    // C-06: with no pinned header nothing is authenticated, whatever the flag says.
    const { authority, provider, uploads } = fakes({ headers: { "Return-Path": "<nikhil@savetrix.com>" } });
    const result = await processInboundEvent(event(), {
      config: config({ requireEmailAuth: false }),
      authority,
      provider,
    });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "authentication_failed");
    assert.equal(uploads.length, 0);
  });

  // ── C-06: the allow-listed address must be the authenticated one ──────────

  async function expectAuthFailed(
    options: Parameters<typeof fakes>[0],
    ev: Partial<NormalizedInboundEvent>,
    cfg: Partial<InboundEmailConfig> = {},
  ) {
    const { authority, provider, uploads } = fakes(options);
    const result = await processInboundEvent(event(ev), { config: config(cfg), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "authentication_failed");
    assert.equal(uploads.length, 0);
  }

  async function expectDone(
    options: Parameters<typeof fakes>[0],
    ev: Partial<NormalizedInboundEvent>,
    cfg: Partial<InboundEmailConfig> = {},
  ) {
    const { authority, provider, uploads } = fakes(options);
    const result = await processInboundEvent(event(ev), { config: config(cfg), authority, provider });
    assert.equal(result.kind, "done");
    assert.equal(uploads.length, 1);
  }

  it("C-06 repro: an allow-listed Return-Path with the attacker's own DMARC is refused", async () => {
    await expectAuthFailed(
      {
        fetchedFrom: "billing@attacker.com",
        headers: {
          "Return-Path": "<nikhil@savetrix.com>",
          "Authentication-Results":
            "mx.resend.com; spf=fail smtp.mailfrom=savetrix.com; dkim=pass header.d=attacker.com; dmarc=pass header.from=attacker.com",
        },
      },
      { from: "billing@attacker.com" },
      { requireEmailAuth: true },
    );
  });

  it("refuses an allow-listed From whose only DKIM pass is unaligned", async () => {
    await expectAuthFailed(
      {
        headers: {
          "Return-Path": "<b@bounce.attacker.com>",
          "Authentication-Results":
            "mx.resend.com; dkim=pass header.d=attacker.com; spf=pass smtp.mailfrom=bounce.attacker.com",
        },
      },
      {},
    );
  });

  it("refuses everything when no authserv-id is pinned", async () => {
    await expectAuthFailed({}, {}, { expectedAuthservId: null });
  });

  it("refuses the SES-format spoof (allow-listed Return-Path, attacker's SPF/DKIM/DMARC)", async () => {
    await expectAuthFailed(
      {
        fetchedFrom: "billing@attacker.com",
        headers: {
          "Return-Path": "<nikhil@savetrix.com>",
          "Authentication-Results":
            "amazonses.com; spf=pass (x) client-ip=1.2.3.4; envelope-from=x@attacker.com; helo=h; dkim=pass header.i=@attacker.com; dmarc=pass header.from=attacker.com",
        },
      },
      { from: "billing@attacker.com" },
      { expectedAuthservId: "amazonses.com" },
    );
  });

  it("refuses another mailbox on a shared domain posing as the allow-listed Return-Path", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord({ ownerEmail: "nikhil@gmail.com" }));
    await expectAuthFailed(
      {
        fetchedFrom: "attacker@gmail.com",
        headers: {
          "Return-Path": "<nikhil@gmail.com>",
          "Authentication-Results":
            "amazonses.com; spf=pass (x) client-ip=1.2.3.4; envelope-from=attacker@gmail.com; helo=h; dkim=pass header.i=@gmail.com; dmarc=pass header.from=gmail.com",
        },
      },
      { from: "attacker@gmail.com" },
      { expectedAuthservId: "amazonses.com" },
    );
  });

  it("accepts From authenticated by DKIM aligned through header.i", async () => {
    await expectDone(
      {
        headers: {
          "Return-Path": "<bounces@gw.example>",
          "Authentication-Results": "mx.resend.com; dkim=pass header.i=@mail.savetrix.com; dmarc=none",
        },
      },
      {},
    );
  });

  it("accepts a Return-Path authenticated by SPF", async () => {
    await expectDone(
      {
        fetchedFrom: '"Billing" <billing@savetrix.com>',
        headers: {
          "Return-Path": "<nikhil@savetrix.com>",
          "Authentication-Results": "mx.resend.com; spf=pass smtp.mailfrom=savetrix.com; dmarc=none",
        },
      },
      { from: "billing@savetrix.com" },
    );
  });

  it("accepts a Return-Path authenticated by SES-format SPF (envelope-from)", async () => {
    await expectDone(
      {
        fetchedFrom: '"Billing" <billing@savetrix.com>',
        headers: {
          "Return-Path": "<nikhil@savetrix.com>",
          "Authentication-Results":
            "amazonses.com; spf=pass (x) client-ip=1.2.3.4; envelope-from=nikhil@savetrix.com; helo=h; dmarc=none",
        },
      },
      { from: "billing@savetrix.com" },
      { expectedAuthservId: "amazonses.com" },
    );
  });

  it("records but does not process while the feature is off, so nothing is lost", async () => {
    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(event(), {
      config: config({ enabled: false }),
      authority,
      provider,
    });
    assert.equal(result.kind, "deferred");
    assert.equal(uploads.length, 0);
    // Left NON-terminal on purpose: replaying the delivery once the flag is on
    // must pick it up rather than skipping it as a duplicate.
    const record = await readMessage("msg_1");
    assert.equal(record?.status, "received");
    await plantStaleRecord(io, record!);
    const again = await claimMessage(seedMessage());
    assert.equal(again.kind, "claimed");
  });

  it("asks for redelivery when the provider fetch fails", async () => {
    const { authority, provider } = fakes({ fetchThrows: true });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "retry");
  });

  it("settles a permanent provider fetch error instead of asking for redelivery (L-32)", async () => {
    const { authority, provider, uploads } = fakes({ fetchThrows: "permanent" });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "invalid_payload");
    const record = await readMessage("msg_1");
    assert.equal(record?.status, "rejected");
    assert.equal(record?.detail, "resend-permanent-401");
    assert.equal(uploads.length, 0);
  });

  it("settles a permanent attachment-listing error (L-32)", async () => {
    const { authority, provider, uploads } = fakes({ listThrows: "permanent" });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "invalid_payload");
    assert.equal(uploads.length, 0);
  });

  it("still asks for redelivery when attachment listing is transiently down", async () => {
    const { authority, provider } = fakes({ listThrows: "transient" });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "retry");
  });

  it("asks for redelivery when the download URL has expired", async () => {
    const { authority, provider, uploads } = fakes({ downloadTransient: true });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "retry");
    assert.equal(uploads.length, 0);
  });

  it("stops permanently when the delegated credential is dead", async () => {
    const { authority, provider } = fakes({ acquireFails: "unauthorized" });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "credential_expired");
  });

  it("asks for redelivery when the token exchange is merely unavailable", async () => {
    const { authority, provider } = fakes({ acquireFails: "transient" });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "retry");
  });

  it("skips a signature logo and still ingests the real invoice", async () => {
    const metas: ResendAttachmentMeta[] = [
      {
        id: "att_logo",
        filename: "logo.png",
        contentType: "image/png",
        contentDisposition: "inline",
        contentId: "<logo@x>",
        sizeBytes: PNG_TINY.length,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_logo?sig=b",
        expiresAt: null,
      },
      {
        id: "att_1",
        filename: "invoice.pdf",
        contentType: "application/pdf",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: PDF.length,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_1?sig=a",
        expiresAt: null,
      },
    ];
    const { authority, provider, uploads } = fakes({
      metas,
      bytes: { att_logo: PNG_TINY, att_1: PDF },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "done");
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].filename, "invoice.pdf");
  });

  it("reports partially_completed when one file is unusable", async () => {
    const metas: ResendAttachmentMeta[] = [
      {
        id: "att_1",
        filename: "invoice.pdf",
        contentType: "application/pdf",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: PDF.length,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_1?sig=a",
        expiresAt: null,
      },
      {
        id: "att_bad",
        filename: "notes.pdf",
        contentType: "application/pdf",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: 50_000,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_bad?sig=c",
        expiresAt: null,
      },
    ];
    // Declared a PDF, actually a ZIP. One bad file must not take the other down.
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40_000, 0)]);
    const { authority, provider, uploads } = fakes({
      metas,
      bytes: { att_1: PDF, att_bad: zip },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "done");
    if (result.kind === "done") assert.equal(result.status, "partially_completed");
    assert.equal(uploads.length, 1);
  });

  it("NEVER re-uploads a file whose previous outcome is unknown", async () => {
    // The duplicate-bill guard. A first attempt posted this file and died before
    // recording the result, so the record says "ingesting". Re-posting could put
    // a second bill in QuickBooks — the backend has no dedupe on
    // (connection, vendor, invoice number). Same policy as lib/api.ts: never
    // re-send a write whose outcome is unknown.
    await claimMessage(seedMessage());
    await plantStaleRecord(
      io,
      seedMessage({
        status: "processing",
        attachments: [
          {
            sha256: "abc",
            providerAttachmentId: "att_1",
            sanitizedFilename: "invoice.pdf",
            status: "ingesting",
            rejectionCode: null,
            detail: null,
            invoiceId: null,
          },
        ],
      }),
    );

    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(uploads.length, 0);
    assert.equal(result.kind, "rejected");
    const record = await readMessage("msg_1");
    assert.equal(record?.attachments[0].status, "failed");
    assert.equal(record?.attachments[0].rejectionCode, "upload_outcome_unknown");
    assert.match(record?.attachments[0].detail ?? "", /duplicate bill/);
    if (result.kind === "rejected") assert.equal(result.code, "upload_outcome_unknown");
  });

  it("an upload whose outcome is unknown (timeout, 504) is failed, never re-posted", async () => {
    const { authority, provider } = fakes({ uploadResults: [{ ok: false, unknown: true }] });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "upload_outcome_unknown");
    const record = await readMessage("msg_1");
    assert.equal(record?.attachments[0].status, "failed");
    assert.equal(record?.attachments[0].rejectionCode, "upload_outcome_unknown");

    const { authority: again, provider: p2, uploads } = fakes();
    await processInboundEvent(event(), { config: config(), authority: again, provider: p2 });
    assert.equal(uploads.length, 0);
  });

  it("[unknown, transient]: the retry uploads only the transient file; the unknown one stays failed", async () => {
    const metas: ResendAttachmentMeta[] = ["att_1", "att_2"].map((id) => ({
      id,
      filename: `${id}.pdf`,
      contentType: "application/pdf",
      contentDisposition: "attachment",
      contentId: null,
      sizeBytes: PDF.length,
      downloadUrl: `https://inbound-cdn.resend.com/em_1/attachments/${id}?sig=a`,
      expiresAt: null,
    }));
    // Different bytes, so the two aren't the same file.
    const bytes = { att_1: PDF, att_2: Buffer.concat([PDF, Buffer.from("2")]) };
    const { authority: failing, provider } = fakes({
      metas,
      bytes,
      uploadResults: [{ ok: false, unknown: true }, { ok: false, transient: true }],
    });
    const first = await processInboundEvent(event(), { config: config(), authority: failing, provider });
    assert.equal(first.kind, "retry");

    const { authority: working, provider: p2, uploads } = fakes({ metas, bytes });
    const second = await processInboundEvent(event(), { config: config(), authority: working, provider: p2 });
    assert.deepEqual(uploads.map((u) => u.filename), ["att_2.pdf"]);
    assert.equal(second.kind, "done");
    if (second.kind === "done") assert.equal(second.status, "partially_completed");
    const record = await readMessage("msg_1");
    const att1 = record?.attachments.find((a) => a.providerAttachmentId === "att_1");
    assert.equal(att1?.status, "failed");
    assert.equal(att1?.rejectionCode, "upload_outcome_unknown");
  });

  it("does not re-upload a file that already completed on an earlier attempt", async () => {
    await claimMessage(seedMessage());
    await plantStaleRecord(
      io,
      seedMessage({
        status: "processing",
        attachments: [
          {
            sha256: "abc",
            providerAttachmentId: "att_1",
            sanitizedFilename: "invoice.pdf",
            status: "completed",
            rejectionCode: null,
            detail: null,
            invoiceId: "inv_earlier",
          },
        ],
      }),
    );

    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(uploads.length, 0);
    assert.equal(result.kind, "done");
    if (result.kind === "done") assert.equal(result.invoiceCount, 1);
  });

  it("re-uploads after a TRANSIENT upload failure, which is not ambiguous", async () => {
    const { authority: failing, provider } = fakes({
      uploadResults: [{ ok: false, transient: true }],
    });
    const first = await processInboundEvent(event(), { config: config(), authority: failing, provider });
    assert.equal(first.kind, "retry");

    // The redelivery succeeds and the invoice is created.
    const { authority: working, provider: p2, uploads } = fakes();
    const second = await processInboundEvent(event(), {
      config: config(),
      authority: working,
      provider: p2,
    });
    assert.equal(second.kind, "done");
    assert.equal(uploads.length, 1);
  });

  it("refuses a virus-flagged message WITHOUT downloading the attachment", async () => {
    const { authority, provider, uploads } = fakes({
      headers: {
        "Return-Path": "<nikhil@savetrix.com>",
        "X-SES-Virus-Verdict": "FAIL",
      },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "malware_detected");
    assert.equal(uploads.length, 0);
  });

  it("proceeds normally when the provider scan passes", async () => {
    const { authority, provider } = fakes({
      headers: {
        "Return-Path": "<nikhil@savetrix.com>",
        "Authentication-Results": AUTH_OK,
        "X-SES-Virus-Verdict": "PASS",
        "X-SES-Spam-Verdict": "PASS",
      },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "done");
  });

  it("says so plainly when the email was forwarded AS AN ATTACHMENT", async () => {
    // Outlook's "Forward as attachment" nests the original message. Reporting
    // that as "no invoice attachment found" sends the accountant hunting for a
    // file they did attach; the actual fix is to forward normally.
    const metas: ResendAttachmentMeta[] = [
      {
        id: "att_nested",
        filename: "Fwd: Invoice.eml",
        contentType: "message/rfc822",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: 90_000,
        downloadUrl: "https://cdn.resend.app/em_1/attachments/att_nested?sig=a",
        expiresAt: null,
      },
    ];
    const { authority, provider, uploads } = fakes({ metas, bytes: {} });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "forwarded_as_attachment");
    assert.equal(uploads.length, 0);
  });

  it("rejects an email whose only attachment is not a supported type", async () => {
    const metas: ResendAttachmentMeta[] = [
      {
        id: "att_1",
        filename: "contract.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        contentDisposition: "attachment",
        contentId: null,
        sizeBytes: 5000,
        downloadUrl: "https://inbound-cdn.resend.com/em_1/attachments/att_1?sig=a",
        expiresAt: null,
      },
    ];
    const { authority, provider, uploads } = fakes({ metas, bytes: {} });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    assert.equal(uploads.length, 0);
  });

  it("rejects an envelope with too many attachments before downloading anything", async () => {
    const metas: ResendAttachmentMeta[] = Array.from({ length: 12 }, (_, index) => ({
      id: `att_${index}`,
      filename: `f${index}.pdf`,
      contentType: "application/pdf",
      contentDisposition: "attachment",
      contentId: null,
      sizeBytes: 1000,
      downloadUrl: `https://inbound-cdn.resend.com/em_1/attachments/att_${index}?sig=a`,
      expiresAt: null,
    }));
    const { authority, provider, uploads } = fakes({ metas });
    const result = await processInboundEvent(event(), {
      config: config({ limits: { maxAttachments: 10, maxFileBytes: 1e7, maxTotalBytes: 4e7 } }),
      authority,
      provider,
    });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "too_many_attachments");
    assert.equal(uploads.length, 0);
  });

  it("ingests with NO per-alias credential stored", async () => {
    // The regression this guards: the pipeline used to refuse outright when an
    // alias carried no sealed refresh token. Uploads are now performed by the
    // service account, so an alias holding no user credential at all is the
    // NORMAL case — and every alias created from now on looks like this.
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord({ sealedRefreshToken: null }));

    const { authority, provider, uploads } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(result.kind, "done");
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].qbId, "qb_acme");
  });

  // ── A LOST MEMBERSHIP ─────────────────────────────────────────────────────
  // A client forwarded invoices for days into a company that had removed the
  // ScanTrix service account from its Team page. Every upload came back 403; the
  // panel said "Active" and "The invoice couldn't be processed."

  it("names a 403 as lost access rather than a generic processing failure", async () => {
    const { authority, provider } = fakes({
      uploadResults: [{ ok: false, detail: "upload-403" }],
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });

    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "forwarding_access_lost");

    // Permanent: 32 hours of redelivery cannot restore a membership.
    assert.equal(classifyRejection("forwarding_access_lost"), "permanent");
    assert.equal(classifyRejection("alias_creator_not_manager"), "permanent");
  });

  // ── THE ALIAS'S CREATOR NO LONGER RUNS THE COMPANY (H-06) ──────────────────

  it("re-checks the alias's creator with the service token before uploading", async () => {
    const { authority, provider, creatorCalls } = fakes();
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "done");
    assert.deepEqual(creatorCalls, [["qb_acme", "user_1", "service-access-xyz"]]);
  });

  it("refuses mail once the creator is removed, demoted or deleted", async () => {
    const { authority, provider, uploads } = fakes({ creator: { ok: true, manages: false } });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "alias_creator_not_manager");
    assert.equal(uploads.length, 0);
    assert.equal((await readMessage("msg_1"))?.status, "rejected");
  });

  it("asks for redelivery when the roster can't be read right now", async () => {
    const { authority, provider, uploads } = fakes({
      creator: { ok: false, reason: "transient", detail: "members-503" },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "retry");
    assert.equal(uploads.length, 0);
  });

  it("reports a roster 403 as lost access and marks the address", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());
    const { authority, provider, uploads } = fakes({
      creator: { ok: false, reason: "access_lost", detail: "members-403" },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "forwarding_access_lost");
    assert.equal(uploads.length, 0);
    assert.ok((await readAlias(ALIAS_HASH))?.accessLostAt);
  });

  it("reports a refused service login during the re-check as credential_expired", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());
    const { authority, provider, uploads } = fakes({
      creator: { ok: false, reason: "unauthorized", detail: "reauth-login-401" },
    });
    const result = await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(result.kind, "rejected");
    if (result.kind === "rejected") assert.equal(result.code, "credential_expired");
    assert.equal(uploads.length, 0);
    assert.ok(!(await readAlias(ALIAS_HASH))?.accessLostAt);
  });

  it("stops reporting the address as healthy once an upload is refused with 403", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());

    const before = await readAlias(ALIAS_HASH);
    assert.ok(before);
    assert.equal(publicAlias(before).delegationActive, true);

    const { authority, provider } = fakes({ uploadResults: [{ ok: false, detail: "upload-403" }] });
    await processInboundEvent(event(), { config: config(), authority, provider });

    const after = await readAlias(ALIAS_HASH);
    assert.ok(after?.accessLostAt);
    // Still `active` — mail is still accepted and recorded — but no longer
    // advertised as working, which is the distinction the badge got wrong.
    assert.equal(after?.active, true);
    assert.equal(publicAlias(after).delegationActive, false);
  });

  it("clears the outage as soon as an upload succeeds again", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());

    const { authority, provider } = fakes({ uploadResults: [{ ok: false, detail: "upload-403" }] });
    await processInboundEvent(event(), { config: config(), authority, provider });
    assert.ok((await readAlias(ALIAS_HASH))?.accessLostAt);

    const { authority: a2, provider: p2 } = fakes();
    await processInboundEvent(event({ providerEventId: "msg_recovered" }), {
      config: config(),
      authority: a2,
      provider: p2,
    });
    assert.equal((await readAlias(ALIAS_HASH))?.accessLostAt, null);
  });

  it("keeps an outage recorded when a later message has nothing to upload", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());

    const { authority, provider } = fakes({ uploadResults: [{ ok: false, detail: "upload-403" }] });
    await processInboundEvent(event(), { config: config(), authority, provider });

    // An email with no usable attachment proves nothing about membership, so it
    // must not clear a real outage by omission.
    const { authority: a2, provider: p2 } = fakes({ metas: [] });
    await processInboundEvent(event({ providerEventId: "msg_empty" }), {
      config: config(),
      authority: a2,
      provider: p2,
    });
    assert.ok((await readAlias(ALIAS_HASH))?.accessLostAt);
  });

  it("keeps the invoice backend's own explanation instead of replacing it", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord());

    const { authority, provider } = fakes({
      uploadResults: [
        { ok: false, detail: "upload-409", message: "Duplicate invoice — '012345' already exists" },
      ],
    });
    await processInboundEvent(event(), { config: config(), authority, provider });

    const stored = await readMessage("msg_1");
    assert.equal(
      stored?.attachments[0]?.upstreamMessage,
      "Duplicate invoice — '012345' already exists",
    );
    // And it reaches the settings panel, which is the whole point: the invoice
    // dashboard was showing this sentence while the panel showed boilerplate.
    const activity = (await readUserRecord("user_1")).recentActivity[0];
    assert.equal(activity?.upstreamMessage, "Duplicate invoice — '012345' already exists");
  });

  it("never stores a user credential on the alias while ingesting", async () => {
    __setInboundBlobIoForTests(memoryIo());
    await createAlias(aliasRecord({ sealedRefreshToken: null }));

    const { authority, provider } = fakes();
    await processInboundEvent(event(), { config: config(), authority, provider });

    const stored = await readAlias(ALIAS_HASH);
    assert.equal(stored?.sealedRefreshToken, null);
  });

  it("treats a redelivery of completed work as a duplicate and uploads nothing", async () => {
    const { authority, provider, uploads } = fakes();
    await processInboundEvent(event(), { config: config(), authority, provider });
    assert.equal(uploads.length, 1);

    const { authority: a2, provider: p2, uploads: u2 } = fakes();
    const again = await processInboundEvent(event(), { config: config(), authority: a2, provider: p2 });
    assert.equal(again.kind, "duplicate");
    assert.equal(u2.length, 0);
  });
});

// ==============================
// UPLOAD OUTCOME: SENT, NEVER SENT, OR UNKNOWN (M-30)
// ==============================

describe("uploadNeverSent", () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const cases: Array<[string, unknown, boolean]> = [
    ["ECONNREFUSED (on cause)", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }), true],
    ["ENOTFOUND (direct)", Object.assign(new Error("x"), { code: "ENOTFOUND" }), true],
    ["TimeoutError", timeout, false],
    ["ECONNRESET", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), false],
    ["null", null, false],
  ];
  for (const [label, err, expected] of cases) {
    it(`${label} → ${expected}`, () => assert.equal(uploadNeverSent(err), expected));
  }
});

describe("ServiceAccountAuthority.uploadInvoice against a stubbed fetch", () => {
  const realFetch = globalThis.fetch;
  const file = { bytes: PDF, filename: "invoice.pdf", mimeType: "application/pdf" };
  const authority = new ServiceAccountAuthority({ email: "svc@example.com", password: "pw" });
  const respond = (impl: () => Promise<Response>) => {
    globalThis.fetch = impl as typeof globalThis.fetch;
  };

  it("504 → unknown, not retryable", async () => {
    try {
      respond(async () => new Response("{}", { status: 504 }));
      const out = await authority.uploadInvoice(file, "tok", "qb_acme");
      assert.equal(out.ok, false);
      if (!out.ok) {
        assert.equal(out.unknown, true);
        assert.equal(out.transient, false);
        assert.equal(out.detail, "upload-outcome-unknown");
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("503 → transient", async () => {
    try {
      respond(async () => new Response("{}", { status: 503 }));
      const out = await authority.uploadInvoice(file, "tok", "qb_acme");
      assert.equal(out.ok, false);
      if (!out.ok) {
        assert.equal(out.transient, true);
        assert.equal(out.unknown, undefined);
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("a timeout → unknown; a refused connection → transient upload-unreachable", async () => {
    try {
      respond(async () => {
        throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
      });
      const timedOut = await authority.uploadInvoice(file, "tok", "qb_acme");
      assert.equal(!timedOut.ok && timedOut.unknown, true);

      respond(async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      });
      const refused = await authority.uploadInvoice(file, "tok", "qb_acme");
      assert.equal(!refused.ok && refused.transient, true);
      if (!refused.ok) assert.equal(refused.detail, "upload-unreachable");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("ServiceAccountAuthority.creatorManages against a stubbed fetch", () => {
  const realFetch = globalThis.fetch;
  const authority = new ServiceAccountAuthority({ email: "svc@example.com", password: "pw" });
  const respond = (impl: (url: string, init?: RequestInit) => Promise<Response>) => {
    globalThis.fetch = impl as typeof globalThis.fetch;
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const roster = (members: unknown[]) => ({
    success: true,
    data: { owner: { userId: { _id: "u1", email: "o@x.com" }, role: "owner", inviteStatus: "accepted" }, members },
  });

  it("owner and accepted admins manage; other roles and absent users don't", async () => {
    try {
      respond(async () => json(roster([{ userId: { _id: "u2" }, role: "admin", inviteStatus: "accepted" }])));
      assert.deepEqual(await authority.creatorManages("qb_acme", "u2", "tok"), { ok: true, manages: true });
      assert.deepEqual(await authority.creatorManages("qb_acme", "u1", "tok"), { ok: true, manages: true });
      assert.deepEqual(await authority.creatorManages("qb_acme", "u3", "tok"), { ok: true, manages: false });

      respond(async () => json(roster([{ userId: { _id: "u2" }, role: "accountant", inviteStatus: "accepted" }])));
      assert.deepEqual(await authority.creatorManages("qb_acme", "u2", "tok"), { ok: true, manages: false });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("403 → access_lost; 503 → transient", async () => {
    try {
      respond(async () => json({}, 403));
      assert.deepEqual(await authority.creatorManages("qb_acme", "u1", "tok"), {
        ok: false,
        reason: "access_lost",
        detail: "members-403",
      });
      respond(async () => json({}, 503));
      const out = await authority.creatorManages("qb_acme", "u1", "tok");
      assert.equal(!out.ok && out.reason, "transient");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("401 and a refused fresh login → unauthorized", async () => {
    try {
      // Both the roster and the fresh login refuse.
      respond(async () => json({}, 401));
      assert.deepEqual(await authority.creatorManages("qb_acme", "u1", "tok"), {
        ok: false,
        reason: "unauthorized",
        detail: "reauth-login-401",
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("401, then a fresh login, then the roster → ok", async () => {
    __setInboundBlobIoForTests(memoryIo());
    const tokens: string[] = [];
    try {
      respond(async (url, init) => {
        if (url.endsWith("/auth/login")) return json({ data: { accessToken: "fresh" } });
        const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        tokens.push(auth);
        return auth === "Bearer fresh" ? json(roster([])) : json({}, 401);
      });
      assert.deepEqual(await authority.creatorManages("qb_acme", "u1", "stale"), { ok: true, manages: true });
      assert.deepEqual(tokens, ["Bearer stale", "Bearer fresh"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("repeated headers from Resend (Saurabh, 15 Dec)", () => {
  // The exact shape Resend sent for a forward from a Microsoft 365 sender:
  // both Authentication-Results headers in ONE string holding a JSON list.
  const ses = "amazonses.com; spf=pass (spfCheck: domain of worklinks.ca designates 52.101.201.138 as permitted sender) client-ip=52.101.201.138; envelope-from=saurabh.kalpasi@worklinks.ca; helo=PH7PR06CU001.outbound.protection.outlook.com; dkim=pass header.i=@pendylum.onmicrosoft.com; dmarc=pass header.from=worklinks.ca;";
  const microsoft = "mx.microsoft.com 1; dkim=none (message not signed) header.d=none;dmarc=none action=none header.from=worklinks.ca;";

  it("reads both headers and trusts the pinned one", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ id: "e1", headers: { "authentication-results": JSON.stringify([ses, microsoft]) } }), {
        status: 200,
      })) as typeof fetch;
    try {
      const fetched = await fetchReceivedEmail("e1", "test-key");
      assert.deepEqual(fetched?.headers["authentication-results"], [ses, microsoft]);
      const derived = deriveAuthResults(fetched!.headers, { expectedAuthservId: "amazonses.com" });
      assert.equal(derived.diagnostics.trust, "verified");
      assert.equal(derived.diagnostics.authservId, "amazonses.com");
      assert.deepEqual(derived.results, { spf: "pass", dkim: "pass", dmarc: "pass" });
      assert.equal(derived.missing, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("leaves ordinary header text alone", () => {
    assert.equal(splitRepeatedHeader("amazonses.com; dmarc=pass"), "amazonses.com; dmarc=pass");
    assert.equal(splitRepeatedHeader("[not json"), "[not json");
    assert.equal(splitRepeatedHeader("[]"), "[]");
    assert.equal(splitRepeatedHeader("[1,2]"), "[1,2]");
  });
});
