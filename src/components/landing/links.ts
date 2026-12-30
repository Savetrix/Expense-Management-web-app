// External links shared by the server and client parts of the public site.
// Kept in a plain module: a constant imported from a "use client" file into a
// Server Component arrives as a client reference, not as the string.

export const APP_STORE_URL = "https://apps.apple.com/us/app/scantrix/id6761996325";

/** The demo booking calendar. While it is empty, /demo is "not found" and stays
 *  out of the footer and the sitemap. */
export const CALENDLY_URL = process.env.NEXT_PUBLIC_CALENDLY_URL ?? "";
