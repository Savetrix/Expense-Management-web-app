import type { SavetrixClient } from "./savetrixClient.js";

// The plan data has no currency field; ScanTrix's Plans page shows "$" (PlansContentV2).
const PRICES_NOTE = "ScanTrix's Plans page shows these prices with \"$\". The plan data has no currency code, so don't name a currency. Tax is added on top.";

export const listPlans = async (client: SavetrixClient): Promise<unknown> => {
  const res = await client.api.get("/subscription/plans");
  const body = res.data as { data?: object };
  return { pricesNote: PRICES_NOTE, ...(body?.data ?? body) };
};

type Slot = { name?: string; locked?: boolean; lockedAt?: string | null; unlockAt?: string | null };

// Each slot names its company; the realm and connection ids are only for the backend.
export const getMySubscription = async (client: SavetrixClient): Promise<unknown> => {
  const res = await client.api.get("/subscription");
  const body = res.data as { data?: { slots?: Slot[] } };
  const sub = body?.data;
  // The plan itself, without the backend's wrapper (success flag, message, status code).
  if (!sub) return body;
  if (!Array.isArray(sub.slots)) return { pricesNote: PRICES_NOTE, ...sub };
  const slots = sub.slots.map(({ name, locked, lockedAt, unlockAt }) => ({ name, locked, lockedAt, unlockAt }));
  return { pricesNote: PRICES_NOTE, ...sub, slots };
};
