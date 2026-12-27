// The email address waiting for its sign-up code, carried from /register to
// /register/verify-otp. It is kept out of the address bar so it never reaches
// analytics, browser history or a referrer.
const KEY = "st_pending_signup_email";

// Used only when the browser blocks sessionStorage: it survives the in-app
// move to the verify page, which is all that is needed there.
let fallback = "";

export function savePendingSignupEmail(email: string) {
  fallback = email;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(KEY, email);
  } catch {
    // Storage is blocked; `fallback` covers it.
  }
}

export function readPendingSignupEmail(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function clearPendingSignupEmail() {
  fallback = "";
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
