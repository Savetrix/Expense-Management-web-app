// Session boundaries: every action that signs a user in resets session-scoped slices.
//
// Run with: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { configureStore } from "@reduxjs/toolkit";

import { microsoftLogin, resetPassword } from "../store/auth/authApi";
import { isSessionBoundary } from "../store/sessionBoundary";
import invoiceReducer, { type InvoiceRecord } from "../store/invoice/invoiceSlice";

describe("isSessionBoundary", () => {
  it("includes resetPassword and microsoftLogin", () => {
    assert.equal(isSessionBoundary(resetPassword.fulfilled({} as never, "r1", {} as never)), true);
    assert.equal(isSessionBoundary(microsoftLogin.fulfilled({} as never, "r1", {} as never)), true);
  });

  it("resetPassword clears the previous session's invoices", () => {
    const store = configureStore({ reducer: { invoice: invoiceReducer } });
    store.dispatch({ type: "invoice/getInvoices/fulfilled", payload: [{ _id: "inv-1" } as InvoiceRecord] });
    assert.equal(store.getState().invoice.invoices.length, 1);
    store.dispatch(resetPassword.fulfilled({} as never, "r1", {} as never));
    assert.deepEqual(store.getState().invoice.invoices, []);
  });
});
