import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { SavetrixClient } from "../client/savetrixClient.js";
import { createClient } from "../client/savetrixClient.js";
import { UpstreamPayloadError } from "../client/unwrap.js";
import type { Config } from "../config.js";
import * as S from "./schemas.js";

import * as invoicesClient from "../client/invoices.js";
import * as quickbooksClient from "../client/quickbooks.js";
import type { ConnectionSummary } from "../client/quickbooks.js";
import * as subscriptionClient from "../client/subscription.js";
import { callSharedTool } from "../client/agentTools.js";
import { mcpName, SHARED_TOOLS, toShape, withMcpToolNames } from "./sharedTools.js";

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const md = (markdown: string) => ({
  content: [{ type: "text" as const, text: markdown }],
});

// A FAILED tool call. MCP's tools/call result carries isError precisely so a
// client and the model can tell a failure from data; without it a body that
// merely says {"success": false} arrives through the same channel as a real
// result and reads to the model like an answer. Every path below that reports
// a failure goes through one of these two, never through text()/md().
const failText = (value: unknown) => ({ ...text(value), isError: true as const });
const failMd = (markdown: string) => ({ ...md(markdown), isError: true as const });

/**
 * Tool annotations. These are what a client (Claude web / Desktop) actually
 * uses to decide what it can auto-approve and what a human has to confirm:
 * readOnlyHint:true is what lets a safe read run without a prompt, and
 * destructiveHint:true is what forces a human to look at a write. This
 * server's own requireConfirm gate only inspects an argument the MODEL
 * supplies, so it is not a human-consent control — these hints drive the one
 * that is.
 *
 * Every classification below comes from what the corresponding function in
 * src/client/*.ts really does (which HTTP verb, against which endpoint, with
 * what effect), not from the tool's name.
 */
interface Hints {
  /** Performs no modification anywhere. */
  readOnly: boolean;
  /** Overwrites or removes something the user already had. */
  destructive: boolean;
  /** Calling twice with the same arguments leaves the same end state. */
  idempotent: boolean;
  /** Reaches a system beyond our own backend (QuickBooks/Intuit, mail, the public web). */
  openWorld: boolean;
}

/** Builds the title + annotations half of a registerTool config. */
const meta = (title: string, hints: Hints): { title: string; annotations: ToolAnnotations } => ({
  title,
  // Also mirrored into annotations.title: that is where the MCP spec put the
  // display name first, and clients predating the top-level Tool.title still
  // read it from there.
  annotations: {
    title,
    readOnlyHint: hints.readOnly,
    destructiveHint: hints.destructive,
    idempotentHint: hints.idempotent,
    openWorldHint: hints.openWorld,
  },
});

/** Pure read of our own backend. */
const READ: Hints = { readOnly: true, destructive: false, idempotent: true, openWorld: false };
/** Pure read whose data comes from QuickBooks via our backend. */
const READ_QB: Hints = { ...READ, openWorld: true };
/** Creates a new record — calling it twice creates two of them. */
const CREATE: Hints = { readOnly: false, destructive: false, idempotent: false, openWorld: false };
const CREATE_QB: Hints = { ...CREATE, openWorld: true };
/** Additive or repeatable write: no pre-existing value is overwritten. */
const WRITE: Hints = { readOnly: false, destructive: false, idempotent: true, openWorld: false };
const WRITE_QB: Hints = { ...WRITE, openWorld: true };
/** Overwrites, removes, deactivates, rejects, posts, or changes billing. */
const DESTRUCTIVE: Hints = { readOnly: false, destructive: true, idempotent: true, openWorld: false };
const DESTRUCTIVE_QB: Hints = { ...DESTRUCTIVE, openWorld: true };

// When a tool fails because the user is not signed in, or is signed in but has
// no active QuickBooks connection, return an actionable link (the pattern the
// big MCP connectors use) instead of a raw error. Returns markdown or null.
const authGuidance = async (
  client: SavetrixClient,
  error: unknown,
): Promise<string | null> => {
  const msg = error instanceof Error ? error.message : String(error);
  const status = (error as any)?.response?.status as number | undefined;
  const web = client.webUrl;

  // 1. Not signed in.
  if (!client.getAccessToken() || status === 401 || /log ?in|sign(ed)? ?in|unauthor|token|session (has )?expired/i.test(msg)) {
    return [
      "## Sign in again",
      "Your ScanTrix sign-in has ended. Disconnect and reconnect ScanTrix in your AI app's connector settings, then try again.",
      `Need an account? Open [${web}](${web}/).`,
    ].join("\n");
  }

  // 2. Signed in, but no active QuickBooks company connected.
  let qbId: string | undefined;
  try { qbId = await client.resolveQbId(); } catch { /* treat as not connected */ }
  if (!qbId) {
    let url: string | undefined;
    try { url = await quickbooksClient.getConnectUrl(client); } catch { /* fall back to tool */ }
    return [
      "## Connect QuickBooks or Xero",
      "This needs a company connected to ScanTrix.",
      url
        ? `Open **[Authorize QuickBooks](${url})** in your browser, then run **savetrix_qb_connections**. For Xero, connect it in ScanTrix.`
        : "Run **savetrix_qb_connect** to get your authorization link.",
    ].join("\n");
  }

  return null;
};

// Applies the caller's explicit qbConnectionId override (if any) before
// running a tool. This server builds a fresh SavetrixClient per request (see
// handleMcp in remoteServer.ts), so savetrix_qb_set_active's effect on one
// call's client is gone by the next — resolveQbId() would otherwise silently
// re-derive whichever connection the backend flags "active" (connection
// health, not "what the user picked"). Setting it here, from the model's own
// explicit qbConnectionId argument, is what actually makes each individual
// call target the right company. See schemas.ts's qbConnectionIdOverride.
const applyQbOverride = (client: SavetrixClient, args: unknown): void => {
  const override = (args as { qbConnectionId?: string } | undefined)?.qbConnectionId;
  if (override) client.setActiveQbId(override);
};

const withClient =
  (client: SavetrixClient) =>
  <TArgs>(fn: (client: SavetrixClient, args: TArgs) => Promise<unknown>) =>
  async (args: TArgs) => {
    applyQbOverride(client, args);
    try {
      const value = await fn(client, args);
      return isReady(value) ? value : text(value);
    } catch (error) {
      // An upstream payload failure already carries the backend's own words
      // and is NOT an auth problem, so it must not be rewritten into "sign in
      // required" guidance just because that text happens to mention a token
      // ("QuickBooks token revoked" matches authGuidance's regex).
      if (error instanceof UpstreamPayloadError) return failText(error.toResult());
      if (error instanceof SharedToolRefusal) return failText(JSON.parse(withMcpToolNames(JSON.stringify(error.answer))));
      const guide = await authGuidance(client, error);
      if (guide) return failMd(guide);
      console.error("[mcp] tool failed:", error);
      return failText({ success: false, message: friendlyMessage(error) });
    }
  };

/**
 * A plain sentence for a failed call. The raw error (stack, upstream body, URLs,
 * key fragments) stays in the server log; a short plain backend message is kept.
 */
export const friendlyMessage = (error: unknown): string => {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const body = (error as { response?: { data?: { message?: unknown; error?: unknown } } })?.response?.data;
  const said = typeof body?.message === "string" ? body.message : typeof body?.error === "string" ? body.error : "";
  if (said && said.length <= 180 && status !== undefined && status < 500 && !/sk-|api key|stack|exception|ECONN|https?:\/\//i.test(said)) {
    return said;
  }
  if (status === 403) return "You don't have permission to do this in this company.";
  if (status === 404) return "ScanTrix couldn't find that. It may have been removed. Check the name or list again.";
  if (status === 429) return "Too many requests just now. Wait a minute and try again.";
  if (status !== undefined && status >= 400 && status < 500) return "ScanTrix couldn't do that with these details. Check them and try again.";
  return "ScanTrix couldn't finish that just now. Try again in a minute, or contact support if it keeps happening.";
};

export interface ToolHostCapabilities {
  /**
   * Mints a short-lived browser upload link. Only the remote connector can
   * supply this (it needs the public URL + token secret); on a local/stdio
   * install it is undefined and filePath is used instead.
   */
  createUploadLink?: () => Promise<string>;
}

/** Guidance shown whenever a remote upload needs a real transport. */
const uploadHelp = async (host: ToolHostCapabilities): Promise<string> => {
  if (!host.createUploadLink) {
    return [
      "## Can't read that file",
      "This server is running locally, so pass an absolute **filePath** on this machine, or a public **fileUrl**.",
    ].join("\n");
  }
  const link = await host.createUploadLink();
  return [
    "## Upload your invoice 📎",
    "I can't read files from your computer — this connector runs on a server, not on your machine.",
    "",
    `👉 **[Click here to upload your invoice](${link})**`,
    "",
    "Pick the photo or PDF on that page. When it says *Uploaded ✓*, come back and ask me to list your invoices — I'll pick it up from there.",
    "",
    "_Already have the file at a public link? Give me the URL instead and I'll fetch it directly._",
  ].join("\n");
};

export const registerSavetrixTools = (
  server: McpServer,
  client: SavetrixClient,
  host: ToolHostCapabilities = {},
): void => {
  const run = withClient(client);
  // createUploadLink is supplied only by remoteServer.ts, so its presence is
  // what tells this registration apart from a local/stdio install. On the
  // remote connector filePath can only reach the connector's own container,
  // so it is dropped from the advertised schema AND refused at runtime.
  const isRemote = Boolean(host.createUploadLink);
  const uploadSchema = (
    isRemote ? S.invoiceUploadRemoteSchema : S.invoiceUploadSchema
  ) as typeof S.invoiceUploadSchema;

  // ── The dashboard chat's tools (17 Dec) ───────────────────────────────
  // One set of tools for the chat and for Claude: each runs in the web app
  // (POST /api/agent/tools/:name) with the same checks, the same "what will
  // change" preview and yes before any change, and the same "via Claude" log.
  for (const tool of SHARED_TOOLS) {
    const hints: Hints = tool.write
      ? tool.confirm
        ? { ...DESTRUCTIVE_QB, idempotent: false }
        : WRITE_QB
      : READ_QB;
    server.registerTool(mcpName(tool), {
      ...meta(tool.title, hints),
      description: tool.description,
      inputSchema: { ...toShape(tool.parameters as Parameters<typeof toShape>[0]), ...S.qbScopedSchema.shape },
    }, run(async (c, a: Record<string, unknown>) => {
      const { qbConnectionId: _company, ...args } = a;
      const result = await callSharedTool(c, tool.name, args);
      const answer = result as { success?: boolean; confirmationRequired?: boolean; preview?: string; confirmationToken?: string; message?: string };
      if (answer?.confirmationRequired && answer.confirmationToken) {
        // Not a failure: ScanTrix is waiting for the person's yes.
        return confirmationNeeded(mcpName(tool), answer.preview ?? "", answer.confirmationToken);
      }
      if (answer && answer.success === false) throw new SharedToolRefusal(answer);
      // Links to ScanTrix screens are app paths in the web chat; here they need the full address.
      return JSON.parse(withMcpToolNames(JSON.stringify(result)).replace(/"link":"\//g, `"link":"${c.webUrl}/`));
    }));
  }

  // ── Onboarding ────────────────────────────────────────────────────────
  server.registerTool("savetrix_get_started", {
    ...meta("Get started", READ_QB),
    description:
      "Show what ScanTrix can do here and whether the company (QuickBooks or Xero) is connected and up to date. Call it first if you are not sure what to do.",
    inputSchema: S.qbScopedSchema,
  }, async (a) => {
    applyQbOverride(client, a);
    const web = client.webUrl;
    let picked: ConnectionSummary | undefined;
    try {
      const id = await client.resolveQbId();
      if (id) picked = ((await quickbooksClient.listConnections(client)) as ConnectionSummary[]).find((c) => c.id === id);
    } catch { /* treated as not connected */ }
    let qbUrl: string | undefined;
    if (!picked) {
      try { qbUrl = await quickbooksClient.getConnectUrl(client); } catch { /* generic step below */ }
    }
    const company = picked
      ? picked.status === "active"
        ? `**${picked.name}** (${picked.software}) is connected.`
        : `**${picked.name}** (${picked.software}) needs reconnecting: open [ScanTrix](${web}/) and reconnect it. Until then, what ScanTrix shows may be out of date and nothing can be sent to ${picked.software}.`
      : qbUrl
        ? `No company is connected yet. Open **[Authorize QuickBooks](${qbUrl})**, or connect Xero in [ScanTrix](${web}/), then run **savetrix_qb_connections**.`
        : `No company is connected yet. Connect QuickBooks or Xero in [ScanTrix](${web}/), then run **savetrix_qb_connections**.`;
    return md(
      [
        "# ScanTrix",
        "",
        "You are signed in.",
        company,
        "",
        "Try: \"What's pending today?\", \"Show my bank lines to review\", \"How much did I spend this month?\", \"Approve Priya's claim\".",
        "Every change shows what will change first and waits for your yes.",
        "",
        `Web app: [${web}](${web}/)`,
      ].join("\n"),
    );
  });

  server.registerTool("savetrix_logout", {
    ...meta("Sign out", WRITE),
    description: "Sign out of ScanTrix here. To use ScanTrix again, reconnect it in your AI app's connector settings.",
    inputSchema: S.confirmSchema.omit({ confirm: true }),
  }, async () => {
    try {
      await client.logout();
      return md("## Signed out\nReconnect ScanTrix in your AI app's connector settings to use it again.");
    } catch (error) {
      console.error("[mcp] logout failed:", error);
      return failText({ success: false, message: friendlyMessage(error) });
    }
  });

  // ── Invoice upload (a file needs a browser upload link) ──────────────
  server.registerTool("savetrix_invoice_upload", {
    ...meta("Upload invoice", { ...CREATE, openWorld: true }),
    description:
      "Upload an invoice photo or PDF and have it scanned. Pass exactly one source. " +
      "Prefer fileUrl (a public https link the server downloads itself). " +
      "filePath works only when this server runs on the same machine as the chat client — a remote connector cannot see your filesystem, " +
      "so never pass a path from a chat sandbox (e.g. /mnt/user-data/...). " +
      "fileBase64 is for tiny files only. " +
      "If you have none of those, call this with no arguments (or use savetrix_invoice_upload_link) to get a browser upload link for the user.",
    inputSchema: uploadSchema,
  }, async (a) => {
    applyQbOverride(client, a);
    const hasSource = Boolean(a.fileUrl || a.filePath || a.fileBase64);
    if (!hasSource) return md(await uploadHelp(host));
    try {
      return text(await invoicesClient.uploadInvoice(client, a, { allowFilePath: !isRemote }));
    } catch (error) {
      const guide = await authGuidance(client, error);
      if (guide) return failMd(guide);
      // A path that only exists on the chat client's machine is the single most
      // common failure here (ENOENT on /mnt/user-data/uploads/...). Hand back
      // the upload link rather than a bare filesystem error — but as a failure,
      // because no invoice was uploaded. (Calling the tool with NO source at
      // all is a documented way to ask for that link, so that path above stays
      // a success.)
      const msg = error instanceof Error ? error.message : String(error);
      if (/ENOENT|no such file|not a file/i.test(msg)) {
        return failMd(await uploadHelp(host));
      }
      return failText({ success: false, message: msg });
    }
  });

  server.registerTool("savetrix_invoice_upload_link", {
    ...meta("Get an invoice upload link", CREATE),
    description:
      "Get a short-lived link the user can open in their browser to upload an invoice photo or PDF. " +
      "Use this whenever the user has a file on their own device and this server is remote.",
    inputSchema: S.qbScopedSchema,
  }, async (a) => {
    applyQbOverride(client, a);
    return md(await uploadHelp(host));
  });

  // ── Companies ─────────────────────────────────────────────────────────
  server.registerTool("savetrix_qb_status", {
    ...meta("QuickBooks status", READ_QB),
    description: "Show the company's connection status: its name, its accounting software, whether it needs reconnecting, and what to do.",
    inputSchema: S.qbScopedSchema,
  }, run(async (c) => {
    const id = await c.resolveQbId();
    if (!id) return { connected: false, message: "No company is connected yet. Connect QuickBooks or Xero in ScanTrix." };
    // The company's own status (qb_connections), not /quickbooks/status, which
    // says only connected:false for a company that needs reconnecting (21 Dec).
    const company = ((await quickbooksClient.listConnections(c)) as ConnectionSummary[]).find((x) => x.id === id);
    if (!company) return { connected: false, message: "That company isn't on this account. Run savetrix_qb_connections." };
    const connected = company.status === "active";
    return {
      company: company.name,
      software: company.software,
      status: company.status,
      connected,
      whatToDo: connected ? "Nothing: it is connected." : `Open ScanTrix and reconnect ${company.name} to ${company.software}. Until then, what ScanTrix shows may be out of date and nothing can be sent to ${company.software}.`,
    };
  }));

  server.registerTool("savetrix_qb_connections", {
    ...meta("List QuickBooks connections", READ_QB),
    description: "List the QuickBooks companies connected to this account.",
    inputSchema: S.confirmSchema.omit({ confirm: true }),
  }, run((c) => quickbooksClient.listConnections(c)));

  server.registerTool("savetrix_qb_set_active", {
    ...meta("Set active QuickBooks connection", READ),
    description:
      "Switch which connected QuickBooks company subsequent tool calls operate on. " +
      "IMPORTANT: this server is stateless between tool calls, so this only affects THIS " +
      "response, not future ones. You (the model) must pass the returned qbConnectionId " +
      "explicitly on every ScanTrix tool call for the rest of the conversation — see the " +
      "warning in the result.",
    inputSchema: S.setActiveSchema,
  }, run(async (c, a) => {
    c.setActiveQbId(a.qbConnectionId);
    return {
      success: true,
      activeQbId: a.qbConnectionId,
      warning:
        `Pass qbConnectionId: "${a.qbConnectionId}" explicitly as an argument on every ` +
        "ScanTrix tool call for the rest of this conversation. This server has no memory " +
        "between tool calls — without that argument, the next call silently falls back to " +
        "whichever connection the backend itself flags active, which may be a different company.",
    };
  }));

  server.registerTool("savetrix_qb_connect", {
    ...meta("Connect QuickBooks", { ...READ_QB, idempotent: false }),
    description:
      "Returns a clickable Intuit authorization link. The user opens it in a browser to authorize, then re-run savetrix_qb_connections to see the new company.",
    inputSchema: S.connectSchema,
  }, async (a) => {
    try {
      const url = await quickbooksClient.getConnectUrl(client, a.redirectAfter);
      return md(
        [
          "## Connect QuickBooks",
          "",
          `👉 **[Click here to authorize QuickBooks](${url})**`,
          "",
          "1. Open the link above in your browser.",
          "2. Sign in to Intuit and approve access for your company.",
          "3. Come back and run **savetrix_qb_connections** to confirm it connected.",
        ].join("\n"),
      );
    } catch (error) {
      return failText({
        success: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // ── Plans (read only; plan and payment changes stay in the app) ──────
  server.registerTool("savetrix_subscription_plans", {
    ...meta("List subscription plans", READ),
    description: "Show available subscription plans and prices.",
    inputSchema: S.confirmSchema.omit({ confirm: true }),
  }, run((c) => subscriptionClient.listPlans(c)));

  server.registerTool("savetrix_subscription_my", {
    ...meta("My subscription", READ),
    description: "Show the current subscription plan and billing cycle.",
    inputSchema: S.confirmSchema.omit({ confirm: true }),
  }, run((c) => subscriptionClient.getMySubscription(c)));

};

/** The answer while ScanTrix waits for the person's yes: the preview, word for word, and the token. */
const READY = Symbol("ready tool result");
const isReady = (value: unknown): value is ReturnType<typeof md> =>
  typeof value === "object" && value !== null && READY in value;
const confirmationNeeded = (tool: string, preview: string, token: string) =>
  Object.assign(md(
    [
      "## Check this before it changes",
      "",
      preview || "(ScanTrix couldn't describe this change.)",
      "",
      "---",
      `Show the person the text above word for word and ask for a clear yes. Only after their yes, call **${tool}** again with exactly the same arguments plus`,
      `\`confirmationToken: "${token}"\`. If they say no or change anything, don't call it; a changed request needs a new preview.`,
    ].join("\n"),
  ), { [READY]: true });

/** A tool that ran but refused (no permission, nothing found, already done): its own plain words. */
class SharedToolRefusal extends Error {
  constructor(readonly answer: { message?: string }) {
    super(answer.message ?? "ScanTrix couldn't do that.");
  }
}

/** What every AI app is told when it connects (the chat's main rules, short). */
export const SERVER_INSTRUCTIONS = [
  "ScanTrix codes and posts a company's bills, receipts and bank lines to QuickBooks or Xero.",
  "Every tool acts on one company; pass qbConnectionId on every call after savetrix_qb_set_active.",
  "Before any change, the tool answers with a preview of what will change: show it to the person word for word, wait for a clear yes, then call the tool again with the same arguments plus the confirmationToken. Never invent a yes.",
  "Use savetrix_summarize_spend for totals instead of adding numbers yourself. Show amounts with their currency.",
  "Use names, never ids, when you talk to the person.",
  "On bank lines, use the Bank screen's column names: 'Vendor / Customer' (the payee, a vendor or a customer) and 'GL account / Match' (the GL account, or the bill or customer invoice the line is matched to).",
].join(" ");

export const buildServer = (config: Config): McpServer => {
  const server = new McpServer(
    { name: "savetrix-mcp-server", version: "1.0.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerSavetrixTools(server, createClient(config));
  return server;
};
