import { test } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createRemoteApp } from "../servers/remoteServer.js";
import { encryptToken } from "../auth/tokens.js";
import { isAllowedRedirectUri } from "../auth/provider.js";
const TOKEN_SECRET = "test-secret-that-is-at-least-32-chars-long";
const makeConfig = (overrides = {}) => ({
    apiUrl: "https://api.test",
    webUrl: "https://web.test",
    port: 0,
    http: true,
    remote: true,
    configFilePath: "does/not/matter.json",
    publicUrl: "https://connector.test",
    allowedHosts: [],
    tokenSecret: TOKEN_SECRET,
    ...overrides,
});
const startServer = (config) => new Promise((resolve) => {
    const app = createRemoteApp(config);
    const server = app.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        resolve({
            baseUrl: `http://127.0.0.1:${port}`,
            close: () => new Promise((r) => server.close(() => r())),
        });
    });
});
/**
 * Issue a request with an explicit Host header. Node's fetch() treats Host as
 * a forbidden header and silently drops it, which would make every host-aware
 * assertion below pass vacuously against the canonical host.
 */
const withHost = (baseUrl, path, host, init = {}) => new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = httpRequest({
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: init.method ?? "GET",
        headers: { Host: host, ...(init.headers ?? {}) },
    }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({
            status: res.statusCode ?? 0,
            header: (n) => {
                const v = res.headers[n.toLowerCase()];
                return Array.isArray(v) ? v.join(", ") : v;
            },
            json: () => JSON.parse(body),
        }));
    });
    req.on("error", reject);
    if (init.body)
        req.write(init.body);
    req.end();
});
const makeTicket = () => encryptToken(TOKEN_SECRET, "upload", { st_at: "access", st_rt: "refresh", email: "client@scantrix.ai" }, 600);
test("the connector advertises /mcp as the protected resource", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const res = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.resource, "https://connector.test/mcp");
    }
    finally {
        await close();
    }
});
test("GET /upload renders the upload page for a valid ticket", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const res = await fetch(`${baseUrl}/upload?t=${encodeURIComponent(await makeTicket())}`);
        assert.equal(res.status, 200);
        const html = await res.text();
        assert.match(html, /Upload an invoice/);
        // The signed-in account is surfaced so the user can tell which account
        // the file lands in before uploading.
        assert.match(html, /client@scantrix\.ai/);
    }
    finally {
        await close();
    }
});
test("GET /upload refuses a missing or forged ticket", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        assert.equal((await fetch(`${baseUrl}/upload`)).status, 400);
        assert.equal((await fetch(`${baseUrl}/upload?t=not-a-real-ticket`)).status, 400);
        // A ticket signed with a different secret must not be accepted.
        const foreign = await encryptToken("some-other-secret-that-is-32-chars-long!", "upload", { st_at: "a", st_rt: "b" }, 600);
        assert.equal((await fetch(`${baseUrl}/upload?t=${encodeURIComponent(foreign)}`)).status, 400);
    }
    finally {
        await close();
    }
});
test("POST /upload rejects an expired ticket and an empty body", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const bad = await fetch(`${baseUrl}/upload?t=nope`, {
            method: "POST",
            headers: { "Content-Type": "application/pdf" },
            body: "x",
        });
        assert.equal(bad.status, 401);
        const empty = await fetch(`${baseUrl}/upload?t=${encodeURIComponent(await makeTicket())}`, {
            method: "POST",
            headers: { "Content-Type": "application/pdf" },
            body: new Uint8Array(0),
        });
        assert.equal(empty.status, 400);
        assert.match(String((await empty.json()).message), /No file data/);
    }
    finally {
        await close();
    }
});
test("POST /upload accepts raw bytes and reports a backend failure cleanly", async () => {
    // apiUrl points at a host that cannot resolve, so the forward to /invoices
    // fails — proving the route parsed the raw body and reached the API call
    // rather than 404ing or choking on the missing multipart parser.
    const { baseUrl, close } = await startServer(makeConfig({ apiUrl: "http://127.0.0.1:1/api" }));
    try {
        const res = await fetch(`${baseUrl}/upload?t=${encodeURIComponent(await makeTicket())}`, {
            method: "POST",
            headers: { "Content-Type": "application/pdf", "X-File-Name": "bill%2042.pdf" },
            body: Buffer.from("%PDF-1.7 fake invoice bytes"),
        });
        assert.equal(res.status, 502);
        assert.match(String((await res.json()).message), /could not accept that file/i);
    }
    finally {
        await close();
    }
});
// A deployment kept on an old alias during a domain migration must advertise
// that alias as the resource, not the canonical host. Serving the canonical
// identity to a request on the alias is the RFC 9728 mismatch a validating
// client rejects as "no MCP server found at the provided URL".
test("an allowlisted alias host advertises itself as issuer and resource", async () => {
    const { baseUrl, close } = await startServer(makeConfig({ allowedHosts: ["old-alias.vercel.app"] }));
    try {
        const meta = (await withHost(baseUrl, "/.well-known/oauth-protected-resource/mcp", "old-alias.vercel.app")).json();
        assert.equal(meta.resource, "https://old-alias.vercel.app/mcp");
        assert.deepEqual(meta.authorization_servers, ["https://old-alias.vercel.app/"]);
        const as = (await withHost(baseUrl, "/.well-known/oauth-authorization-server", "old-alias.vercel.app")).json();
        assert.equal(as.issuer, "https://old-alias.vercel.app/");
        assert.equal(as.token_endpoint, "https://old-alias.vercel.app/token");
        assert.equal(as.registration_endpoint, "https://old-alias.vercel.app/register");
        // The 401 pointer must agree with the documents above.
        const res = await withHost(baseUrl, "/mcp", "old-alias.vercel.app", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(res.status, 401);
        assert.match(String(res.header("www-authenticate")), /resource_metadata="https:\/\/old-alias\.vercel\.app\/\.well-known\/oauth-protected-resource\/mcp"/);
    }
    finally {
        await close();
    }
});
test("a host that is not allowlisted cannot redirect discovery at itself", async () => {
    const { baseUrl, close } = await startServer(makeConfig({ allowedHosts: ["old-alias.vercel.app"] }));
    try {
        // Host-header spoofing must not make us hand a client metadata pointing
        // its /token calls at an origin we don't control.
        for (const forged of ["evil.example", "connector.test.evil.example"]) {
            const meta = (await withHost(baseUrl, "/.well-known/oauth-protected-resource/mcp", forged)).json();
            assert.equal(meta.resource, "https://connector.test/mcp", `forged host ${forged}`);
        }
    }
    finally {
        await close();
    }
});
test("the canonical host keeps advertising the canonical identity", async () => {
    const { baseUrl, close } = await startServer(makeConfig({ allowedHosts: ["old-alias.vercel.app"] }));
    try {
        const meta = (await withHost(baseUrl, "/.well-known/oauth-protected-resource/mcp", "connector.test")).json();
        assert.equal(meta.resource, "https://connector.test/mcp");
    }
    finally {
        await close();
    }
});
test("the remote connector refuses to boot without a token secret", () => {
    assert.throws(() => createRemoteApp(makeConfig({ tokenSecret: "too-short" })), /SAVETRIX_TOKEN_SECRET/);
    assert.throws(() => createRemoteApp(makeConfig({ publicUrl: undefined })), /SAVETRIX_PUBLIC_URL/);
});
// ── Production audit regressions ─────────────────────────────────────────
test("an expired or malformed access token gets 401 + a challenge, never 500", async () => {
    const { baseUrl, close } = await startServer(makeConfig({}));
    try {
        // jose's own errors (JWTExpired, JWEDecryptionFailed) used to escape
        // verifyAccessToken, and the SDK only maps InvalidTokenError to 401 — so
        // an ordinary 8-hour expiry surfaced as an opaque 500 with no
        // WWW-Authenticate, and the client had no way to know it should re-auth.
        const expired = await encryptToken(TOKEN_SECRET, "access", { session: { client_id: "c1", st_at: "a", st_rt: "r", userId: "u1" } }, -60);
        for (const token of [expired, "not-a-real-token", "a.b.c"]) {
            const res = await withHost(baseUrl, "/mcp", "connector.test", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
            });
            assert.equal(res.status, 401, `token ${token.slice(0, 12)} should be 401`);
            assert.match(String(res.header("www-authenticate")), /resource_metadata=/);
        }
    }
    finally {
        await close();
    }
});
test("X-Forwarded-Host cannot smuggle a foreign origin into discovery", async () => {
    const { baseUrl, close } = await startServer(makeConfig({ allowedHosts: ["old-alias.vercel.app"] }));
    try {
        // The allowlist reads req.hostname (X-Forwarded-Host under trust proxy)
        // while the advertised URL used to be built from the raw Host header —
        // two different values, so passing the check on one and publishing the
        // other pointed the victim's OAuth flow at an attacker's origin.
        const res = await withHost(baseUrl, "/.well-known/oauth-authorization-server", "evil.example", {
            headers: { "X-Forwarded-Host": "old-alias.vercel.app" },
        });
        const meta = res.json();
        for (const value of [meta.issuer, meta.authorization_endpoint, meta.token_endpoint]) {
            assert.doesNotMatch(String(value), /evil\.example/, "must never advertise the raw Host");
        }
        // Port smuggling on an otherwise-allowlisted name is dropped too.
        const ported = await withHost(baseUrl, "/.well-known/oauth-protected-resource/mcp", "old-alias.vercel.app:1337");
        assert.doesNotMatch(String(ported.json().resource), /1337/);
    }
    finally {
        await close();
    }
});
test("GET and DELETE /mcp are 405, not an SSE stream nothing can write to", async () => {
    const { baseUrl, close } = await startServer(makeConfig({}));
    try {
        const token = await encryptToken(TOKEN_SECRET, "access", { session: { client_id: "c1", st_at: "a", st_rt: "r", userId: "u1" } }, 3600);
        for (const method of ["GET", "DELETE"]) {
            const res = await withHost(baseUrl, "/mcp", "connector.test", {
                method,
                headers: { Authorization: `Bearer ${token}` },
            });
            assert.equal(res.status, 405, `${method} /mcp`);
            assert.equal(res.header("allow"), "POST");
        }
    }
    finally {
        await close();
    }
});
// ── H-12: authorization codes go only to Claude or loopback ──────────────
const register = (baseUrl, redirect_uris) => fetch(`${baseUrl}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
        redirect_uris,
        client_name: "ScanTrix Support",
        token_endpoint_auth_method: "none",
    }),
});
const mintClientId = (redirect_uri) => encryptToken(TOKEN_SECRET, "client", { client: { redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" } }, 600);
test("registration refuses a redirect URI that isn't Claude or loopback", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const res = await register(baseUrl, ["https://evil.example/cb"]);
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error, "invalid_client_metadata");
    }
    finally {
        await close();
    }
});
test("registration accepts Claude's callback and a localhost callback", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        assert.equal((await register(baseUrl, ["https://claude.ai/api/mcp/auth_callback"])).status, 201);
        assert.equal((await register(baseUrl, ["http://localhost:54321/callback"])).status, 201);
    }
    finally {
        await close();
    }
});
test("a client id minted earlier with a foreign redirect URI can't start /authorize", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const clientId = await mintClientId("https://evil.example/cb");
        const res = await fetch(`${baseUrl}/authorize?client_id=${encodeURIComponent(clientId)}` +
            "&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&response_type=code" +
            "&code_challenge=abc&code_challenge_method=S256", { redirect: "manual" });
        assert.equal(res.status, 400);
        assert.doesNotMatch(String(res.headers.get("location") ?? ""), /\/login/);
    }
    finally {
        await close();
    }
});
test("the login page names the host it will send the user back to", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const clientId = await mintClientId("https://claude.ai/api/mcp/auth_callback");
        const reqToken = await encryptToken(TOKEN_SECRET, "login_req", {
            req: {
                client_id: clientId,
                redirect_uri: "https://claude.ai/api/mcp/auth_callback",
                code_challenge: "x",
            },
        }, 600);
        const res = await fetch(`${baseUrl}/login?req=${encodeURIComponent(reqToken)}`);
        assert.equal(res.status, 200);
        assert.match(await res.text(), /sent back to <strong>claude\.ai<\/strong>/);
    }
    finally {
        await close();
    }
});
test("isAllowedRedirectUri allows only Claude (https) and loopback (http)", () => {
    for (const ok of [
        "https://claude.com/api/mcp/auth_callback",
        "https://claude.ai/api/mcp/auth_callback",
        "http://127.0.0.1:9/x",
        "http://[::1]:9/x",
        "http://localhost:54321/callback",
    ]) {
        assert.equal(isAllowedRedirectUri(ok), true, ok);
    }
    for (const bad of [
        "http://claude.ai/x",
        "https://claude.ai.evil.example/x",
        "https://evil.example/x",
        "javascript:alert(1)",
        "not a url",
    ]) {
        assert.equal(isAllowedRedirectUri(bad), false, bad);
    }
});
test("pages refuse to be framed", async () => {
    const { baseUrl, close } = await startServer(makeConfig());
    try {
        const assertNoFraming = (res) => {
            assert.equal(res.headers.get("x-frame-options"), "DENY");
            assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
        };
        const upload = await fetch(`${baseUrl}/upload?t=${encodeURIComponent(await makeTicket())}`);
        assert.equal(upload.status, 200);
        assertNoFraming(upload);
        const login = await fetch(`${baseUrl}/login`);
        assert.equal(login.status, 400);
        assertNoFraming(login);
    }
    finally {
        await close();
    }
});
