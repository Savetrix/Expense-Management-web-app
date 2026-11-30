import { getPagination, unwrapList } from "./unwrap.js";
const INVOICE_PAGE = 100;
/**
 * "What's pending?" (30 Nov): the same rules as the ScanTrix Dashboard's
 * "Needs your attention" cards, for what ScanTrix's backend holds — invoices
 * to review (postedStatus "pending"; the backend ignores a status filter, so
 * every page is counted), reimbursements waiting for this person's approval,
 * and month-end schedules to review. Bank lines live in the ScanTrix web app,
 * not here, so they are pointed to rather than counted. One source failing
 * (for example month end on a company or role without it) never hides the others.
 */
export const pendingSummary = async (client, webUrl) => {
    const invoices = async () => {
        const get = (page) => client.api.get("/invoices", { params: { page, limit: INVOICE_PAGE } });
        const first = await get(1);
        const pages = Math.max(1, Number(getPagination(first)?.totalPages) || 1);
        const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => get(i + 2)));
        return [first, ...rest].reduce((n, res) => n + unwrapList(res, ["invoices"]).filter((i) => i?.postedStatus === "pending").length, 0);
    };
    const reimbursements = async () => Number((await client.api.get("/expense-claims/summary")).data?.data?.assignedToMe) || 0;
    const monthEnd = async () => {
        const list = (await client.api.get("/month-end/prepayments")).data?.data?.prepayments;
        return (Array.isArray(list) ? list : []).filter((p) => p?.displayStatus === "review").length;
    };
    const item = async (what, count, path) => {
        try {
            return { what, count: await count(), link: `${webUrl}${path}` };
        }
        catch {
            return { what, count: null, note: "Not available for this person or company right now.", link: `${webUrl}${path}` };
        }
    };
    const items = await Promise.all([
        item("Invoices to review", invoices, "/invoices?type=pending"),
        item("Reimbursements waiting for your approval", reimbursements, "/reimbursements"),
        item("Month-end schedules to review", monthEnd, "/month-end"),
    ]);
    return { items, bankLines: `Bank lines to post are on the ScanTrix Dashboard: ${webUrl}/dashboard` };
};
