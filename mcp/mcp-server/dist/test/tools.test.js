import { test } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, registerSavetrixTools } from "../tools/index.js";
import { SavetrixClient } from "../client/savetrixClient.js";
import { MemorySessionStore } from "../session.js";
import * as S from "../tools/schemas.js";
import { SHARED_TOOLS, toZod } from "../tools/sharedTools.js";
const testConfig = {
    apiUrl: "https://api.test",
    webUrl: "https://web.test",
    port: 8000,
    http: false,
    remote: false,
    configFilePath: "does/not/matter.json",
    allowedHosts: [],
};
/** Every tool as a connected MCP client actually sees it. */
const listTools = async () => {
    const server = buildServer(testConfig);
    const client = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return (await client.listTools()).tools;
};
/** Advertised input properties for one tool, as a client actually sees them. */
const advertisedProps = async (host) => {
    const client = new SavetrixClient({
        baseURL: "https://api.test",
        session: new MemorySessionStore(),
    });
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerSavetrixTools(server, client, host);
    const mcpClient = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await mcpClient.connect(clientTransport);
    const tool = (await mcpClient.listTools()).tools.find((t) => t.name === "savetrix_invoice_upload");
    const schema = tool?.inputSchema;
    return Object.keys(schema?.properties ?? {}).sort();
};
const KEPT = [
    "savetrix_get_started",
    "savetrix_logout",
    "savetrix_invoice_upload",
    "savetrix_invoice_upload_link",
    "savetrix_qb_status",
    "savetrix_qb_connections",
    "savetrix_qb_set_active",
    "savetrix_qb_connect",
    "savetrix_subscription_plans",
    "savetrix_subscription_my",
];
test("the MCP has every dashboard chat tool, plus sign-out, upload, companies and plans", async () => {
    const names = (await listTools()).map((t) => t.name);
    for (const tool of SHARED_TOOLS)
        assert.ok(names.includes(`savetrix_${tool.name}`), `missing savetrix_${tool.name}`);
    for (const name of KEPT)
        assert.ok(names.includes(name), `missing ${name}`);
    assert.equal(names.length, SHARED_TOOLS.length + KEPT.length, "no other tools");
    assert.equal(new Set(names).size, names.length, "no duplicate names");
    // 17 Dec: sign-in happens when the app connects; plans are bought on the web;
    // disconnecting a company and profile edits stay in the app.
    for (const gone of [
        "savetrix_login",
        "savetrix_subscription_choose",
        "savetrix_qb_disconnect",
        "savetrix_account_update_profile",
        "savetrix_invoice_list",
        "savetrix_team_invite",
        "savetrix_pending_summary",
    ]) {
        assert.ok(!names.includes(gone), `${gone} should be gone`);
    }
});
test("every registered tool declares annotations with a readOnlyHint", async () => {
    const tools = await listTools();
    for (const tool of tools) {
        const a = tool.annotations;
        assert.ok(a, `${tool.name} has no annotations`);
        assert.equal(typeof a.readOnlyHint, "boolean", `${tool.name} readOnlyHint`);
        assert.equal(typeof a.destructiveHint, "boolean", `${tool.name} destructiveHint`);
        assert.equal(typeof a.title, "string", `${tool.name} annotations.title`);
        assert.ok(a.title.length > 0, `${tool.name} title is empty`);
        assert.equal(tool.title, a.title, `${tool.name} title must match annotations.title`);
        assert.ok(!(a.readOnlyHint && a.destructiveHint), `${tool.name} cannot be both read-only and destructive`);
    }
});
test("changes are marked destructive and reads stay read-only, as the chat marks them", async () => {
    const byName = new Map((await listTools()).map((t) => [t.name, t]));
    for (const tool of SHARED_TOOLS) {
        const a = byName.get(`savetrix_${tool.name}`)?.annotations;
        if (tool.confirm)
            assert.equal(a?.destructiveHint, true, `${tool.name} must be destructive`);
        assert.equal(a?.readOnlyHint, !tool.write, `${tool.name} readOnlyHint`);
    }
    for (const name of ["savetrix_post_bank_line", "savetrix_approve_reimbursement", "savetrix_publish_prepayment", "savetrix_create_vendor"]) {
        assert.equal(byName.get(name)?.annotations?.destructiveHint, true, name);
    }
});
test("a change's schema offers confirmationToken, and every tool takes the company override", async () => {
    const byName = new Map((await listTools()).map((t) => [t.name, t]));
    const props = (name) => Object.keys((byName.get(name)?.inputSchema).properties ?? {});
    assert.ok(props("savetrix_post_bank_line").includes("confirmationToken"));
    assert.ok(!props("savetrix_list_bank_lines").includes("confirmationToken"));
    for (const tool of SHARED_TOOLS)
        assert.ok(props(`savetrix_${tool.name}`).includes("qbConnectionId"), tool.name);
});
test("toZod reads the chat's schema shapes: nullable, arrays of objects, enums", () => {
    const nullable = toZod({ type: ["string", "null"] });
    assert.equal(nullable.safeParse(null).success, true);
    assert.equal(nullable.safeParse(3).success, false);
    const rows = toZod({ type: "array", items: { type: "object", properties: { date: { type: "string" }, amount: { type: "number" } }, required: ["date", "amount"] } });
    assert.equal(rows.safeParse([{ date: "2026-12-01", amount: -4.5 }]).success, true);
    assert.equal(rows.safeParse([{ date: "2026-12-01" }]).success, false);
    const tab = toZod({ type: "string", enum: ["to_review", "posted"] });
    assert.equal(tab.safeParse("posted").success, true);
    assert.equal(tab.safeParse("other").success, false);
});
// ── 17 Dec: the shared tools run in the web app ─────────────────────────
async function connectWith(setup) {
    const instance = axios.create();
    const mock = new MockAdapter(instance);
    const client = new SavetrixClient({ baseURL: "https://api.test", webUrl: "https://web.test", session: new MemorySessionStore(), axiosInstance: instance });
    client.setTokens("at", "rt");
    mock.onGet("/qb-connections").reply(200, { data: { connections: [{ _id: "qb-1", status: "active" }] } });
    setup(mock);
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerSavetrixTools(server, client, {});
    const mcpClient = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await mcpClient.connect(clientTransport);
    return { mock, mcpClient };
}
const ROUTE = "https://web.test/api/agent/tools/";
test("a shared tool runs in the web app with the person's token and company, and shows MCP tool names", async () => {
    const { mock, mcpClient } = await connectWith((m) => m.onPost(`${ROUTE}list_bank_lines`).reply(200, { result: { lines: [], hint: "Use list_gl_accounts for ids." } }));
    const result = await mcpClient.callTool({ name: "savetrix_list_bank_lines", arguments: { search: "uber", qbConnectionId: "qb-picked" } });
    assert.notEqual(result.isError, true);
    const sent = mock.history.post[0];
    assert.deepEqual(JSON.parse(sent.data), { args: { search: "uber" } }, "the company override is a header, not an argument");
    assert.equal(sent.headers?.["X-QB-Id"], "qb-picked");
    assert.equal(sent.headers?.Authorization, "Bearer at");
    assert.match(result.content[0].text, /savetrix_list_gl_accounts/);
    mock.restore();
});
test("live test 21 Dec: a link to a ScanTrix screen is a full address, not an app path", async () => {
    const { mock, mcpClient } = await connectWith((m) => m.onPost(`${ROUTE}get_pending_summary`).reply(200, { result: { items: [{ what: "Invoices to review", count: 7, link: "/invoices?type=pending" }] } }));
    const result = await mcpClient.callTool({ name: "savetrix_get_pending_summary", arguments: {} });
    assert.match(result.content[0].text, /"link": ?"https:\/\/web\.test\/invoices\?type=pending"/);
    mock.restore();
});
test("a change answers with the preview and a token first, and runs only when called again with it", async () => {
    const { mock, mcpClient } = await connectWith((m) => m.onPost(`${ROUTE}exclude_bank_line`).reply((config) => {
        const { args } = JSON.parse(config.data);
        return args.confirmationToken
            ? [200, { result: { success: true, excluded: 1 } }]
            : [200, { result: { success: false, confirmationRequired: true, preview: "Exclude 1 bank line: 3 Dec, Uber, money out $12.40.", confirmationToken: "v1.r.1.mac" } }];
    }));
    const ask = await mcpClient.callTool({ name: "savetrix_exclude_bank_line", arguments: { transactionId: "t1" } });
    assert.notEqual(ask.isError, true, "waiting for a yes is not a failure");
    assert.match(ask.content[0].text, /Exclude 1 bank line: 3 Dec, Uber, money out \$12\.40\./);
    assert.match(ask.content[0].text, /confirmationToken: "v1\.r\.1\.mac"/);
    const done = await mcpClient.callTool({ name: "savetrix_exclude_bank_line", arguments: { transactionId: "t1", confirmationToken: "v1.r.1.mac" } });
    assert.notEqual(done.isError, true);
    assert.equal(JSON.parse(mock.history.post[1].data).args.confirmationToken, "v1.r.1.mac");
    mock.restore();
});
test("a refusal is a tool error in the tool's own plain words", async () => {
    const { mock, mcpClient } = await connectWith((m) => m.onPost(`${ROUTE}post_bank_line`).reply(200, { result: { success: false, message: "Only an owner, admin or accountant can post bank lines." } }));
    const result = await mcpClient.callTool({ name: "savetrix_post_bank_line", arguments: { transactionId: "t1" } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Only an owner, admin or accountant can post bank lines\./);
    mock.restore();
});
test("a server failure shows a plain sentence, never the raw error or a key", async () => {
    const { mock, mcpClient } = await connectWith((m) => m.onPost(`${ROUTE}summarize_spend`).reply(500, { message: "OpenAI 401 Incorrect API key provided: sk-proj-abc123 at handler (/var/task/x.js:1)" }));
    const result = await mcpClient.callTool({ name: "savetrix_summarize_spend", arguments: { groupBy: "vendor" } });
    assert.equal(result.isError, true);
    const text = String(result.content[0].text);
    assert.doesNotMatch(text, /sk-proj|API key|var\/task|401/);
    assert.match(text, /Try again/);
    mock.restore();
});
test("an expired sign-in asks to reconnect, not to run a login tool", async () => {
    const { mock, mcpClient } = await connectWith((m) => {
        m.onPost(`${ROUTE}list_vendors`).reply(401, { error: "Your ScanTrix sign-in has expired.", code: "TOKEN_EXPIRED" });
        m.onPost("/auth/refresh").reply(401, { message: "invalid refresh token" });
    });
    const result = await mcpClient.callTool({ name: "savetrix_list_vendors", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /reconnect ScanTrix/i);
    assert.doesNotMatch(result.content[0].text, /savetrix_login/);
    mock.restore();
});
test("deep eval R2: a remote call with an expired session and no company asks to sign in again, not to connect QuickBooks", async () => {
    const instance = axios.create();
    const mock = new MockAdapter(instance);
    // The remote per-request client: never refreshes in place (createClientForTokens).
    const client = new SavetrixClient({ baseURL: "https://api.test", webUrl: "https://web.test", session: new MemorySessionStore(), axiosInstance: instance, refreshOnUnauthorized: false });
    client.setTokens("expired-at", "rt");
    mock.onGet("/qb-connections").reply(401, { message: "jwt expired" });
    // The web route answers a call with no X-QB-Id before it checks auth.
    mock.onPost(`${ROUTE}list_vendors`).reply(400, { error: "Pick a company first." });
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerSavetrixTools(server, client, {});
    const mcpClient = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await mcpClient.connect(clientTransport);
    const result = await mcpClient.callTool({ name: "savetrix_list_vendors", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Sign in again/);
    assert.doesNotMatch(result.content[0].text, /Connect QuickBooks|savetrix_qb_connect/);
    assert.equal(mock.history.post.length, 0, "the call never goes out without a company");
    mock.restore();
});
test("an upstream 200-with-success:false on a company list is a tool error, not an empty list", async () => {
    const { mock, mcpClient } = await connectWith(() => { });
    mock.onGet("/qb-connections").reply(200, { success: false, message: "QuickBooks token revoked — reconnect required" });
    const result = await mcpClient.callTool({ name: "savetrix_qb_connections", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(String(result.content?.[0]?.text ?? ""), /QuickBooks token revoked/);
    mock.restore();
});
// filePath on the remote connector is an arbitrary read of the connector's
// OWN container (it can never see the user's machine), and that container's
// environment holds SAVETRIX_TOKEN_SECRET. createUploadLink is supplied only
// by remoteServer.ts, so it is what distinguishes the two modes.
test("the remote connector does not advertise filePath on savetrix_invoice_upload", async () => {
    const props = await advertisedProps({
        createUploadLink: async () => "https://connector.test/upload?t=x",
    });
    assert.ok(!props.includes("filePath"), "remote mode must not advertise a container-filesystem read");
    assert.ok(props.includes("fileUrl"), "fileUrl is the remote transport and must survive");
});
test("a local/stdio install still advertises filePath", async () => {
    const props = await advertisedProps({});
    assert.deepEqual(props, ["fileBase64", "fileName", "filePath", "fileUrl", "mimeType", "qbConnectionId"]);
});
// Defense in depth behind encodeURIComponent: that encodes `/` but NOT `.`,
// so an id is only safe if the traversal characters never get that far.
test("id schemas reject traversal-shaped values", () => {
    for (const bad of ["../../users/me", "..", "..%2F..", "a/b", "a\\b", "a?b", "a#b", "a.b", "x".repeat(129), ""]) {
        assert.equal(S.setActiveSchema.safeParse({ qbConnectionId: bad }).success, false, `qbConnectionId ${bad}`);
        assert.equal(S.qbScopedSchema.safeParse({ qbConnectionId: bad }).success, false, `qbConnectionId override ${bad}`);
    }
});
test("id schemas still accept the id shapes the backend really returns", () => {
    for (const good of ["68b3f2c1a4d5e6f708192a3b", "9341457544400313", "qb-1", "conn_1", "1"]) {
        assert.equal(S.setActiveSchema.safeParse({ qbConnectionId: good }).success, true, good);
        assert.equal(S.qbScopedSchema.safeParse({ qbConnectionId: good }).success, true, good);
    }
});
// 21 Dec test in Claude: get_started said "connected" for a company that needs
// reconnecting, and a Xero company was listed as QuickBooks.
test("get_started names the company and says when it needs reconnecting; connections show their software", async () => {
    const { mock, mcpClient } = await connectWith(() => { });
    mock.onGet("/qb-connections").reply(200, {
        data: { connections: [
                { _id: "qb-1", name: "Sandbox Co", status: "reconnect_required" },
                { _id: "xe-1", name: "Demo Co", status: "active", provider: { id: "xero", name: "Xero" } },
            ] },
    });
    const started = await mcpClient.callTool({ name: "savetrix_get_started", arguments: { qbConnectionId: "qb-1" } });
    assert.match(started.content[0].text, /Sandbox Co\*\* \(QuickBooks\) needs reconnecting/);
    const ok = await mcpClient.callTool({ name: "savetrix_get_started", arguments: { qbConnectionId: "xe-1" } });
    assert.match(ok.content[0].text, /Demo Co\*\* \(Xero\) is connected/);
    const list = await mcpClient.callTool({ name: "savetrix_qb_connections", arguments: {} });
    assert.deepEqual(JSON.parse(list.content[0].text).map((c) => c.software), ["QuickBooks", "Xero"]);
    mock.restore();
});
test("qb_status names the company, its status and what to do, without the realm id", async () => {
    const { mock, mcpClient } = await connectWith(() => { });
    mock.onGet("/qb-connections").reply(200, { data: { connections: [{ _id: "qb-1", name: "Sandbox Co", status: "reconnect_required", realmId: "9341" }] } });
    mock.onGet("/quickbooks/status").reply(200, { data: { connected: false, realmId: null } });
    const r = await mcpClient.callTool({ name: "savetrix_qb_status", arguments: { qbConnectionId: "qb-1" } });
    const body = JSON.parse(r.content[0].text);
    assert.equal(body.company, "Sandbox Co");
    assert.equal(body.status, "reconnect_required");
    assert.match(body.whatToDo, /reconnect/i);
    assert.equal("realmId" in body, false);
    mock.restore();
});
test("line items keep their tax code and accept a null GL", () => {
    for (const name of ["update_invoice", "post_invoice_to_qb"]) {
        const schema = toZod(SHARED_TOOLS.find((t) => t.name === name).parameters);
        const parsed = schema.parse({
            invoiceId: "inv1",
            vendorId: "v1",
            extractedData: { lineItems: [{ description: "x", quantity: 1, unitPrice: 1, amount: 1, glAccountId: null, taxCodeId: "EXEMPT" }] },
        });
        assert.equal(parsed.extractedData.lineItems[0].taxCodeId, "EXEMPT", name);
    }
});
