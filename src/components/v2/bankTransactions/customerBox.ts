// What the Vendor / Customer box says about the customer list (23 Dec): on his
// company the list was silently empty, so the only choice left was "Add as new
// customer", which makes a duplicate in QuickBooks. Pure, so it can be tested.
import type { CustomersStatus } from "./types";

/** The line at the top of the box while the list is loading or after it failed, with "Try again". */
export function customerNotice(status: CustomersStatus, providerName: string, onRetry?: () => void): { text: string; action?: { label: string; onClick: () => void } } | undefined {
  if (status.state === "failed") return { text: `Customers couldn't be loaded from ${providerName}: ${status.message}`, action: onRetry ? { label: "Try again", onClick: onRetry } : undefined };
  if (status.state === "loading") return { text: `Loading customers from ${providerName}…` };
  return undefined;
}

/** "Add as new customer" only once the list is there: otherwise an existing customer is added again. */
export const canAddCustomer = (status: CustomersStatus) => status.state === "ready";
