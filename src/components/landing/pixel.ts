import { trackMeta } from "@/lib/tracking";

// Shared Meta Pixel helper for the landing page's signup CTAs.
// Fires the "Lead" event on click. Reporting only — this does not change
// any ad set's optimization goal.
export function trackSignupClick() {
  trackMeta("Lead");
}
