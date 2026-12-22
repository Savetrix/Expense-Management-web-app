import type { Discount, ExtraCharge, LineItem } from "@/store/invoice/invoiceSlice";

// The invoice-level GL / tax code ScanTrix filled in that no person has picked yet (#42).
export type AiFilled = { gl?: { id: string; reason: string }; tax?: { id: string; reason: string } };

// A pending Save never stores a value only the AI picked: the invoice's and
// every row's GL/tax equal to it go out empty (the vendor mapping fills them later).
export function withoutAiFill<P extends { glAccountId: string | null; taxCodeId: string | null; lineItems: LineItem[]; extraCharges: ExtraCharge[]; discounts: Discount[] }>(
  payload: P,
  ai: AiFilled | null,
): P {
  const gl = ai?.gl?.id;
  const tax = ai?.tax?.id;
  if (!gl && !tax) return payload;
  const rowGl = <T extends { glAccountId?: string | null }>(row: T): T => (gl && row.glAccountId === gl ? { ...row, glAccountId: null } : row);
  return {
    ...payload,
    glAccountId: gl && payload.glAccountId === gl ? null : payload.glAccountId,
    taxCodeId: tax && payload.taxCodeId === tax ? null : payload.taxCodeId,
    lineItems: payload.lineItems.map((item) => ({
      ...item,
      glAccountId: gl && item.glAccountId === gl ? undefined : item.glAccountId,
      taxCodeId: tax && item.taxCodeId === tax ? null : item.taxCodeId,
    })),
    extraCharges: payload.extraCharges.map(rowGl),
    discounts: payload.discounts.map(rowGl),
  };
}
