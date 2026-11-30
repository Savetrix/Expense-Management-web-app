import { z } from "zod";
// Every id below is interpolated into a REST path by src/client/*. Even with
// encodeURIComponent at each of those call sites, `.` survives encoding, so a
// value like "..%2f.." still collapses under WHATWG URL normalization and can
// walk out of /invoices/ (and out of the /api base) into any other backend
// route under the user's own credentials. This is the layer that makes that
// impossible in the first place.
//
// Deliberately permissive: these ids come from several sources with different
// shapes — Mongo ObjectIds (24 hex) for invoices/vendors/members, numeric
// QuickBooks entity ids, and the qb-connection _id that the tests and the
// SAVETRIX_QB_CONNECTION_ID env var use in hyphenated forms ("qb-1",
// "conn-1"). Rather than guess a single format and break a real id, allow the
// whole alphanumeric/underscore/hyphen space and nothing else: no `/`, `\`,
// `.`, `?`, `#`, `%`, or whitespace can appear.
const idString = () => z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, "must be a plain id (letters, digits, _ or -)");
// This remote connector is stateless per request (a fresh ScanTrixClient is
// built for every /mcp call — see handleMcp in remoteServer.ts), so
// savetrix_qb_set_active setting an in-memory activeQbId has zero effect on
// the NEXT tool call: it just gets discarded and resolveQbId() re-derives
// from whichever connection the backend itself flags "active" (a connection-
// health concept, not "what the user is currently working on" — the same
// reason the web app tracks the chosen company client-side in Redux instead
// of asking the backend). Every QB-scoped tool below accepts this override so
// the MODEL — which does have memory across tool calls in one conversation —
// can carry the user's selection forward explicitly instead of relying on
// server-side state that doesn't exist.
const qbConnectionIdOverride = idString()
    .optional()
    .describe("Explicitly target this QuickBooks connection (from savetrix_qb_connections). " +
    "Required on every call after switching companies with savetrix_qb_set_active — " +
    "this stateless server cannot remember your selection between tool calls, so you " +
    "must pass it yourself on every subsequent ScanTrix tool call for the rest of this conversation.");
// Shared empty-args-plus-override schema for QB-scoped tools that otherwise
// take no parameters (status/list/sync calls).
export const qbScopedSchema = z.object({ qbConnectionId: qbConnectionIdOverride });
export const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
});
export const confirmSchema = z.object({ confirm: z.boolean() });
export const updateProfileSchema = z.object({
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    phone: z.string().optional(),
});
export const invoiceListSchema = z.object({
    page: z.number().int().min(1).default(1),
    limit: z.number().int().min(1).max(100).default(100),
    status: z.enum(["pending", "manual", "auto", "failed"]).optional(),
    qbConnectionId: qbConnectionIdOverride,
});
export const invoiceIdSchema = z.object({ invoiceId: idString(), qbConnectionId: qbConnectionIdOverride });
// MUST stay a flat z.object with every field optional. A z.union here
// serializes to a top-level `anyOf`, which is illegal for an MCP/Anthropic
// tool input_schema ("must have type 'object' and not have oneOf/anyOf/allOf
// at the top level"). The SDK does not reject it — it silently emits
// `{"type":"object","properties":{}}`, i.e. a tool Claude sees as taking NO
// arguments at all. That is exactly how remote uploads broke. Which fields
// are required depends on the source, so that is enforced at runtime in
// resolveUploadSource() instead of in the schema.
export const invoiceUploadSchema = z.object({
    fileUrl: z
        .string()
        .min(1)
        .optional()
        .describe("Public https:// URL of the invoice. The server downloads it — best option for a remote connector."),
    filePath: z
        .string()
        .min(1)
        .optional()
        .describe("Absolute path on the machine running the server. Local/stdio installs only; never valid for a remote connector."),
    fileBase64: z
        .string()
        .min(1)
        .optional()
        .describe("Base64 file bytes. Only for very small files (<8 KB); larger payloads are rejected by the MCP client before they reach the server."),
    fileName: z.string().min(1).optional().describe("File name, e.g. invoice.pdf. Required with fileBase64."),
    mimeType: z.string().min(1).optional().describe("Overrides the content type guessed from the file extension."),
    qbConnectionId: qbConnectionIdOverride,
});
// The remote connector runs in a shared serverless container, and the only
// filesystem it can reach is its OWN — not the user's. So filePath there is
// not merely useless, it is an arbitrary read of the deployment (including
// /proc/self/environ, which carries SAVETRIX_TOKEN_SECRET, the key that
// encrypts every OAuth artifact this server issues). Don't advertise a
// property that has no legitimate remote use; resolveUploadSource enforces
// the same rule at runtime for callers that ignore the schema.
export const invoiceUploadRemoteSchema = invoiceUploadSchema.omit({ filePath: true });
export const lineItemSchema = z.object({
    description: z.string(),
    quantity: z.number(),
    unitPrice: z.number(),
    amount: z.number(),
    glAccountId: z.string().optional(),
});
export const extractedDataSchema = z.object({
    vendorName: z.string().optional(),
    currency: z.string().optional(),
    invoiceNumber: z.string().optional(),
    invoiceDate: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    amountBeforeTax: z.number().optional(),
    taxAmount: z.number().optional(),
    totalAmount: z.number().optional(),
    glAccountId: z.string().nullable().optional(),
    taxCodeId: z.string().nullable().optional(),
    lineItems: z.array(lineItemSchema).optional(),
    description: z.string().nullable().optional(),
    vendorAddress: z.string().nullable().optional(),
    bankingDetails: z.string().nullable().optional(),
});
export const invoiceUpdateSchema = z.object({
    invoiceId: idString(),
    extractedData: extractedDataSchema,
    qbConnectionId: qbConnectionIdOverride,
});
export const postToQbSchema = z.object({
    invoiceId: idString(),
    vendorId: idString(),
    extractedData: extractedDataSchema,
    confirm: z.boolean(),
    qbConnectionId: qbConnectionIdOverride,
});
export const rejectInvoiceSchema = z.object({
    invoiceId: idString(),
    reason: z.string().optional(),
    confirm: z.boolean(),
    qbConnectionId: qbConnectionIdOverride,
});
export const vendorListSchema = z.object({
    status: z.enum(["active", "inactive"]).default("active"),
    qbConnectionId: qbConnectionIdOverride,
});
export const vendorCreateSchema = z.object({
    displayName: z.string().min(1),
    currency: z.string().min(1),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    address: z.string().optional(),
    glAccountId: z.string().optional(),
    taxCodeId: z.string().optional(),
    qbConnectionId: qbConnectionIdOverride,
});
export const vendorUpdateSchema = z.object({
    vendorId: idString(),
    displayName: z.string().optional(),
    currency: z.string().optional(),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    address: z.string().optional(),
    glAccountId: z.string().optional(),
    taxCodeId: z.string().optional(),
    qbConnectionId: qbConnectionIdOverride,
});
export const vendorIdSchema = z.object({ vendorId: idString(), qbConnectionId: qbConnectionIdOverride });
export const deactivateVendorSchema = z.object({
    vendorId: idString(),
    confirm: z.boolean(),
    qbConnectionId: qbConnectionIdOverride,
});
export const accountCreateSchema = z.object({
    name: z.string().min(1),
    accountType: z.string().min(1),
    accountSubType: z.string().optional(),
    qbConnectionId: qbConnectionIdOverride,
});
export const setActiveSchema = z.object({ qbConnectionId: idString() });
export const disconnectSchema = z.object({ qbConnectionId: idString(), confirm: z.boolean() });
export const connectSchema = z.object({ redirectAfter: z.string().optional() });
export const inviteMemberSchema = z.object({
    email: z.string().email(),
    role: z.enum(["admin", "accountant", "contributor"]),
    confirm: z.boolean(),
    qbConnectionId: qbConnectionIdOverride,
});
export const removeMemberSchema = z.object({
    memberId: idString(),
    confirm: z.boolean(),
    qbConnectionId: qbConnectionIdOverride,
});
export const choosePlanSchema = z.object({
    plan: z.enum(["standard", "enterprise"]),
    billingInterval: z.enum(["monthly", "yearly"]),
    confirm: z.boolean(),
});
