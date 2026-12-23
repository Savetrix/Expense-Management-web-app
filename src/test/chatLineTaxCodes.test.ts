// M-31: the chat's invoice detail shows each line's tax code, and the
// update/post tool schemas accept it (and a null line GL) so edits keep it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { toInvoiceDetailChatContext } from "../lib/chatbot/context";
import { chatToolSchemas } from "../lib/chatbot/toolSchemas";
import type { InvoiceRecord } from "../store/invoice/invoiceSlice";

describe("chat line tax codes (M-31)", () => {
  it("the invoice detail keeps each line's taxCodeId", () => {
    const ctx = toInvoiceDetailChatContext({
      _id: "i1",
      postedStatus: "pending",
      extractedData: {
        lineItems: [
          { description: "A", quantity: 1, unitPrice: 10, amount: 10, taxCodeId: "TAX-A" },
          { description: "B", quantity: 1, unitPrice: 5, amount: 5, glAccountId: null, taxCodeId: "EXEMPT" },
        ],
      },
    } as unknown as InvoiceRecord);
    assert.equal(ctx.lineItems?.[0].taxCodeId, "TAX-A");
    assert.equal(ctx.lineItems?.[1].taxCodeId, "EXEMPT");
  });

  for (const name of ["update_invoice", "post_invoice_to_qb"]) {
    it(`${name} line items accept a taxCodeId and a null glAccountId`, () => {
      const tool = chatToolSchemas.find((t) => t.function.name === name);
      assert.ok(tool, name);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const line = (tool.function.parameters as any).properties.extractedData.properties.lineItems.items.properties;
      assert.deepEqual(line.taxCodeId, { type: ["string", "null"] });
      assert.ok(line.glAccountId.type.includes("null"));
    });
  }
});
