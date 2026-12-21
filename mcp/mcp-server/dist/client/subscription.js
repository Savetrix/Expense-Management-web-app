// The plan data has no currency field; ScanTrix's Plans page shows "$" (PlansContentV2).
const PRICES_NOTE = "ScanTrix's Plans page shows these prices with \"$\". The plan data has no currency code, so don't name a currency. Tax is added on top.";
export const listPlans = async (client) => {
    const res = await client.api.get("/subscription/plans");
    return { pricesNote: PRICES_NOTE, ...res.data };
};
// Each slot names its company; the realm and connection ids are only for the backend.
export const getMySubscription = async (client) => {
    const res = await client.api.get("/subscription");
    const body = res.data;
    const sub = body?.data;
    if (!sub || !Array.isArray(sub.slots))
        return body;
    const slots = sub.slots.map(({ name, locked, lockedAt, unlockAt }) => ({ name, locked, lockedAt, unlockAt }));
    return { ...body, data: { ...sub, slots } };
};
