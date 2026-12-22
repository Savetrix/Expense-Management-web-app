// The plan data has no currency field; ScanTrix's Plans page shows "$" (PlansContentV2).
const PRICES_NOTE = "ScanTrix's Plans page shows these prices with \"$\". The plan data has no currency code, so don't name a currency. Tax is added on top.";
export const listPlans = async (client) => {
    const res = await client.api.get("/subscription/plans");
    const body = res.data;
    return { pricesNote: PRICES_NOTE, ...(body?.data ?? body) };
};
// Each slot names its company; the realm and connection ids are only for the backend.
export const getMySubscription = async (client) => {
    const res = await client.api.get("/subscription");
    const body = res.data;
    const sub = body?.data;
    // The plan itself, without the backend's wrapper (success flag, message, status code).
    if (!sub)
        return body;
    if (!Array.isArray(sub.slots))
        return { pricesNote: PRICES_NOTE, ...sub };
    const slots = sub.slots.map(({ name, locked, lockedAt, unlockAt }) => ({ name, locked, lockedAt, unlockAt }));
    return { pricesNote: PRICES_NOTE, ...sub, slots };
};
