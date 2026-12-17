import { z, type ZodTypeAny } from "zod";

import { MCP_PREFIX, SHARED_TOOLS, type SharedTool } from "./shared.generated.js";

type JsonSchema = {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};

/** The small JSON Schema subset the chat's tool schemas use (type, enum, items, properties, required). */
export const toZod = (schema: JsonSchema): ZodTypeAny => {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type ?? "string"];
  const nullable = types.includes("null");
  const type = types.find((t) => t !== "null") ?? "string";
  let out: ZodTypeAny;
  if (schema.enum?.length && schema.enum.every((v) => typeof v === "string")) {
    out = z.enum(schema.enum as [string, ...string[]]);
  } else if (type === "number" || type === "integer") {
    out = type === "integer" ? z.number().int() : z.number();
  } else if (type === "boolean") {
    out = z.boolean();
  } else if (type === "array") {
    out = z.array(schema.items ? toZod(schema.items) : z.unknown());
  } else if (type === "object") {
    out = schema.properties ? z.object(toShape(schema)).passthrough() : z.record(z.unknown());
  } else {
    out = z.string();
  }
  if (nullable) out = out.nullable();
  return schema.description ? out.describe(schema.description) : out;
};

/** A JSON Schema object's properties as a zod shape (what registerTool takes). */
export const toShape = (schema: JsonSchema): Record<string, ZodTypeAny> => {
  const required = new Set(schema.required ?? []);
  return Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([key, prop]) => {
      const field = toZod(prop);
      return [key, required.has(key) ? field : field.optional()];
    }),
  );
};

/** MCP name of a shared tool, e.g. savetrix_list_bank_lines. */
export const mcpName = (tool: Pick<SharedTool, "name">): string => `${MCP_PREFIX}${tool.name}`;

/** Rewrites chat tool names in a result ("call list_vendors") to their MCP names. */
const NAME_PATTERN = new RegExp(`(?<![\\w])(${SHARED_TOOLS.map((t) => t.name).join("|")})(?![\\w])`, "g");
export const withMcpToolNames = (text: string): string =>
  text.replace(NAME_PATTERN, (_m, name: string) => `${MCP_PREFIX}${name}`);

export { SHARED_TOOLS };
