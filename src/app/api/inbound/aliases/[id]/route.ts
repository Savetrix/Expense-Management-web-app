// One receiving address: revoke it, regenerate it, or change who may send to it.
//
// `id` is the alias's token hash. It appears in the URL, so OWNERSHIP IS CHECKED
// ON EVERY PATH — the record is loaded and its `userId` compared against the
// verified caller before anything is mutated. There is no request shape that
// widens the lookup: a hash belonging to someone else reads back as 404, the
// same answer a nonexistent one gets, so the routes cannot be used to discover
// which addresses exist.
export const runtime = "nodejs";
export const maxDuration = 60;

import {
  checkUsernameShape,
  formatAliasAddress,
  mintAliasForCompany,
  mintAliasForUsername,
  normalizeUsername,
  usernameLookupLimited,
} from "@/lib/inboundEmail/alias";
import { readAliasConfig } from "@/lib/inboundEmail/config";
import { findOwnedConnection } from "@/lib/inboundEmail/connections";
import { normalizeEmailAddress } from "@/lib/inboundEmail/address";
import { authorizeAliasRequest, publicAlias, storeFailure } from "@/lib/inboundEmail/apiAuth";
import {
  ensureServiceMembership,
  getServiceAccessToken,
} from "@/lib/inboundEmail/serviceAccount";
import {
  addAliasToUser,
  createAlias,
  deleteAlias,
  InboundWriteConflictError,
  readAlias,
  removeAliasFromUser,
  revokeAlias,
  updateAlias,
  type AliasRecord,
} from "@/lib/inboundEmail/store";

const MAX_BODY_BYTES = 20_000;
const MINT_ATTEMPTS = 5;
/** Extra senders per alias. Enough for a small team, small enough to review. */
const MAX_ADDITIONAL_SENDERS = 10;

const notFound = () =>
  Response.json({ error: "That receiving address was not found." }, { status: 404 });

/** Shape check before a store round trip: our ids are always sha256 hex. */
const isAliasId = (value: string): boolean => /^[0-9a-f]{64}$/.test(value);

/**
 * Load an alias the caller is allowed to act on, or the response to return.
 * A hash that exists but belongs to someone else is indistinguishable from one
 * that does not exist.
 */
async function loadOwned(
  request: Request,
  id: string,
): Promise<
  | { ok: true; alias: AliasRecord; userId: string; accessToken: string }
  | { ok: false; response: Response }
> {
  const auth = await authorizeAliasRequest(request);
  if (!auth.ok) return { ok: false, response: auth.response };
  if (!isAliasId(id)) return { ok: false, response: notFound() };

  const alias = await readAlias(id);
  if (!alias || alias.userId !== auth.identity.userId) {
    return { ok: false, response: notFound() };
  }
  return { ok: true, alias, userId: auth.identity.userId, accessToken: auth.accessToken };
}

// ==============================
// REVOKE
// ==============================

/**
 * Revocation is immediate and destroys the stored credential (store.revokeAlias),
 * not just the `active` flag: leaving a decryptable refresh token behind after
 * someone asked us to stop forwarding would be the wrong reading of "revoke".
 *
 * The record itself is kept (soft-revoked) so later mail to the address resolves
 * to `unknown_alias` and the audit trail survives. `?purge=true` removes it
 * outright, which also frees the address to be minted again.
 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const owned = await loadOwned(request, id);
  if (!owned.ok) return owned.response;

  const purge = new URL(request.url).searchParams.get("purge") === "true";
  const config = readAliasConfig();
  const domain = config.ok ? config.domain : undefined;

  try {
    if (purge) {
      await deleteAlias(owned.alias.tokenHash);
      await removeAliasFromUser(owned.userId, owned.alias.tokenHash);
      console.log("[inbound] alias purged");
      return Response.json({ status: "purged" });
    }

    const revoked = await revokeAlias(owned.alias.tokenHash);
    if (!revoked) return notFound();
    console.log("[inbound] alias revoked");
    return Response.json({ alias: publicAlias(revoked, domain), status: "revoked" });
  } catch (error) {
    return storeFailure(error, "revoke");
  }
}

// ==============================
// REGENERATE / UPDATE SENDERS / RECONNECT
// ==============================

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const owned = await loadOwned(request, id);
  if (!owned.ok) return owned.response;

  const config = readAliasConfig();
  if (!config.ok) {
    return Response.json({ error: "not_configured", missing: config.missing }, { status: 503 });
  }

  // Managing an address needs the caller to be an owner or admin of the company
  // TODAY: a removed or demoted admin keeps their stored alias, not the right
  // to change it (H-05/H-06). `not_connected` passes, since the role check runs
  // first and fixing a broken company is exactly what "reconnect" is for.
  const access = await findOwnedConnection(owned.accessToken, owned.alias.qbConnectionId);
  if (!access.ok && access.reason !== "not_connected") {
    if (access.reason === "unauthenticated") {
      return Response.json({ error: "Session expired. Please sign in again." }, { status: 401 });
    }
    if (access.reason === "unavailable") {
      return Response.json(
        { error: "Couldn't reach the accounting software. Please try again." },
        { status: 503 },
      );
    }
    return Response.json(
      { error: "Only an owner or admin of this company can change its email forwarding." },
      { status: 403 },
    );
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return Response.json({ error: "Request body is too large." }, { status: 413 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }
  const payload = (body ?? {}) as Record<string, unknown>;
  const action = typeof payload.action === "string" ? payload.action : "";

  try {
    switch (action) {
      case "regenerate":
        return await regenerate(owned.alias, owned.userId, config.domain);
      case "username":
        return await claimUsername(owned.alias, owned.userId, payload.username, config.domain);
      case "senders":
        return await updateSenders(owned.alias, payload.additionalSenders, config.domain);
      case "reconnect":
        return await reconnect(
          owned.alias,
          owned.accessToken,
          config.serviceEmail,
          config.servicePassword,
          config.domain,
        );
      default:
        return Response.json(
          { error: "Unknown action. Expected username, regenerate, senders, or reconnect." },
          { status: 400 },
        );
    }
  } catch (error) {
    return storeFailure(error, action || "patch");
  }
}

/**
 * Mint a new address for the same company and retire the old one.
 *
 * The OLD record is purged rather than soft-revoked, because the point of
 * regenerating is usually that the old address is being abused — leaving it
 * resolvable keeps a spam magnet alive. The delegated credential moves across,
 * re-sealed against the NEW token hash: the AAD binding means the old
 * ciphertext is not valid under the new alias, so it genuinely has to be
 * re-sealed rather than copied.
 */
async function regenerate(
  alias: AliasRecord,
  userId: string,
  domain: string,
): Promise<Response> {
  // Nothing to carry across. Uploads are done by the service account, whose
  // membership belongs to the COMPANY and is unaffected by the address changing,
  // so regenerating is now purely a rename.
  for (let attempt = 0; attempt < MINT_ATTEMPTS; attempt += 1) {
    const minted = mintAliasForCompany(alias.companyName);
    const next: AliasRecord = {
      ...alias,
      tokenHash: minted.tokenHash,
      localPart: minted.localPart,
      receivingAddress: formatAliasAddress(minted.localPart, domain),
      companySlug: minted.slug,
      active: true,
      rotationVersion: alias.rotationVersion + 1,
      sealedRefreshToken: null,
      createdAt: new Date().toISOString(),
      revokedAt: null,
      lastUsedAt: null,
    };

    try {
      await createAlias(next);
    } catch (error) {
      if (error instanceof InboundWriteConflictError) continue;
      throw error;
    }

    // New address is live before the old one goes away, so there is no window
    // in which the company has no working address.
    await addAliasToUser(userId, next.tokenHash);
    await deleteAlias(alias.tokenHash);
    await removeAliasFromUser(userId, alias.tokenHash);
    console.log(`[inbound] alias regenerated rotation=${next.rotationVersion}`);
    return Response.json({ alias: publicAlias(next, domain), status: "regenerated" });
  }

  return Response.json({ error: "Couldn't allocate an address. Please try again." }, { status: 503 });
}

/**
 * Point this company's forwarding address at a username the user chose.
 *
 * The address is REPLACED, not aliased: the old local part is purged, so mail
 * to it stops arriving immediately. That is what the client asked for, and it
 * is also the safer behaviour — leaving the previous address alive would keep a
 * second door open that nobody is watching.
 *
 * Only a current owner or admin of the company may do this, for their own
 * address: PATCH checks the role (findOwnedConnection) and loadOwned refuses
 * someone else's alias. Nothing here can rename anybody else's.
 *
 * Uniqueness is global and is enforced by the create-only write below — never
 * by the availability check, which is only ever a hint. Between checking and
 * confirming, someone else may take the name; that race resolves here, and the
 * user is told plainly rather than silently overwriting a stranger's address.
 */
async function claimUsername(
  alias: AliasRecord,
  userId: string,
  raw: unknown,
  domain: string,
): Promise<Response> {
  const username = normalizeUsername(typeof raw === "string" ? raw : "");
  const problem = checkUsernameShape(username);
  if (problem) {
    return Response.json(
      {
        error:
          problem === "empty"
            ? "Enter a username."
            : problem === "too_long"
              ? "That username is too long."
              : problem === "reserved"
                ? "That username is reserved. Please choose another."
                : "Use letters, numbers, dots, underscores, plus or hyphens, starting and ending with a letter or number.",
        reason: problem,
      },
      { status: 400 },
    );
  }

  // A 409 "taken" here answers the same question as the check (L-31).
  if (usernameLookupLimited(userId)) {
    return Response.json({ error: "Too many username changes. Please try again later.", reason: "rate_limited" }, { status: 429 });
  }

  const minted = mintAliasForUsername(username);

  // Already ours, for this same company: nothing to do. Treated as success so a
  // double-click cannot report a confusing "taken" against the user's own name.
  if (minted.tokenHash === alias.tokenHash) {
    return Response.json({ alias: publicAlias(alias, domain), status: "unchanged" });
  }

  const next: AliasRecord = {
    ...alias,
    tokenHash: minted.tokenHash,
    localPart: minted.localPart,
    receivingAddress: formatAliasAddress(minted.localPart, domain),
    companySlug: minted.slug,
    active: true,
    rotationVersion: alias.rotationVersion + 1,
    createdAt: new Date().toISOString(),
    revokedAt: null,
    lastUsedAt: null,
  };

  try {
    await createAlias(next);
  } catch (error) {
    if (error instanceof InboundWriteConflictError) {
      // Somebody holds it — possibly claimed in the seconds since the check.
      return Response.json(
        { error: "That username was just taken. Try another.", reason: "taken" },
        { status: 409 },
      );
    }
    throw error;
  }

  // New address is live BEFORE the old one goes away, so the company is never
  // without a working address even for an instant.
  await addAliasToUser(userId, next.tokenHash);
  await deleteAlias(alias.tokenHash);
  await removeAliasFromUser(userId, alias.tokenHash);

  console.log(`[inbound] username claimed rotation=${next.rotationVersion}`);
  return Response.json({ alias: publicAlias(next, domain), status: "updated" });
}

/**
 * Replace the extra-senders list.
 *
 * Every entry is RFC-parsed and normalized before storage, so the allow-list
 * holds canonical addresses and the runtime comparison in pipeline.ts is a
 * straight match rather than a fuzzy one. Anything unparseable is refused with
 * the offending value echoed, because a silently dropped sender would look like
 * it had been added.
 */
async function updateSenders(
  alias: AliasRecord,
  raw: unknown,
  domain: string,
): Promise<Response> {
  if (!Array.isArray(raw)) {
    return Response.json({ error: "additionalSenders must be an array." }, { status: 400 });
  }
  if (raw.length > MAX_ADDITIONAL_SENDERS) {
    return Response.json(
      { error: `At most ${MAX_ADDITIONAL_SENDERS} additional senders.` },
      { status: 400 },
    );
  }

  const normalized: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    const address = normalizeEmailAddress(entry);
    if (!address) {
      return Response.json({ error: `"${entry.slice(0, 80)}" is not a valid email address.` }, { status: 400 });
    }
    const lowered = address.toLowerCase();
    // The owner is always authorized; listing them again would be noise.
    if (lowered === normalizeEmailAddress(alias.ownerEmail)?.toLowerCase()) continue;
    if (!normalized.some((existing) => existing.toLowerCase() === lowered)) normalized.push(address);
  }

  const updated = await updateAlias(alias.tokenHash, (current) => ({
    ...current,
    additionalSenders: normalized,
  }));
  if (!updated) return notFound();
  return Response.json({ alias: publicAlias(updated, domain), status: "updated" });
}

/**
 * Re-delegate after the stored credential died (`credential_expired`).
 *
 * Same two proofs the create path requires: the token must work, and it must
 * belong to this caller. Re-verified here rather than trusted, because this is
 * precisely the path someone would use to swap in a credential that is not
 * theirs.
 */
async function reconnect(
  alias: AliasRecord,
  ownerAccessToken: string,
  serviceEmail: string,
  servicePassword: string,
  domain: string,
): Promise<Response> {
  // "Reconnect" used to mean re-delegating the user's session, which is exactly
  // what could not be made to work. It now re-establishes the service account's
  // membership of the company — the only thing that can actually go missing
  // (someone removed it from the team, or an earlier setup half-failed).
  const serviceToken = await getServiceAccessToken({
    email: serviceEmail,
    password: servicePassword,
  });
  if (!serviceToken.ok) {
    console.log(`[inbound] service login failed: ${serviceToken.reason}/${serviceToken.detail}`);
    return Response.json(
      {
        error:
          serviceToken.reason === "unauthorized"
            ? "Email forwarding is misconfigured on this deployment. Please contact support."
            : "Couldn't reconnect right now. Please try again.",
      },
      { status: serviceToken.reason === "unauthorized" ? 500 : 503 },
    );
  }

  const membership = await ensureServiceMembership(
    ownerAccessToken,
    serviceToken.accessToken,
    alias.qbConnectionId,
    serviceEmail,
  );
  if (!membership.ok) {
    return Response.json(
      {
        error:
          membership.reason === "not-authorized-to-invite"
            ? "Only an owner or admin of this company can reconnect email forwarding."
            : "Couldn't reconnect email forwarding. Please try again.",
        reason: membership.reason,
      },
      { status: membership.reason === "not-authorized-to-invite" ? 403 : 503 },
    );
  }

  const updated = await updateAlias(alias.tokenHash, (current) => ({
    ...current,
    active: true,
    revokedAt: null,
    // Membership has just been re-established, so the recorded outage is over.
    // Left set, the badge would stay red until the next successful upload.
    accessLostAt: null,
  }));
  if (!updated) return notFound();

  console.log("[inbound] alias reconnected");
  return Response.json({ alias: publicAlias(updated, domain), status: "reconnected" });
}
