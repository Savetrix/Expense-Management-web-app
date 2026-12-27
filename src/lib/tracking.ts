import type { PostHog } from "posthog-js";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

type Props = Record<string, string>;

export const GA_ID = process.env.NEXT_PUBLIC_GA_ID ?? "";
const PH_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "";
const PH_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";

/* Public pages only. Signed-in app pages are never tracked. Add new marketing pages here. */
const PUBLIC_PAGES = ["/blog", "/ebooks", "/compare", "/faq", "/demo", "/register", "/privacy-policy", "/terms-and-conditions"];
/* Tracked on the exact address only: pages under /login (the Microsoft sign-in pop-up) are never tracked. */
const EXACT_PAGES = ["/", "/login"];
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const KEEP = [...UTM, "gclid", "gbraid", "wbraid", "li_fat_id", "fbclid"];

export const isPublicPage = (path: string) =>
  EXACT_PAGES.includes(path) || PUBLIC_PAGES.some((p) => path === p || path.startsWith(`${p}/`));

/* Removes everything from a link except campaign values, so emails and tokens never leave the site. */
export function cleanUrl(value: string): string {
  try {
    const url = new URL(value);
    const kept = new URLSearchParams();
    for (const key of KEEP) {
      const v = url.searchParams.get(key);
      if (v) kept.set(key, v);
    }
    const query = kept.toString();
    return url.origin + url.pathname + (query ? `?${query}` : "");
  } catch {
    return "";
  }
}

function cleanProps(props?: Record<string, unknown>) {
  for (const key in props) {
    const v = props[key];
    if (typeof v === "string" && /^https?:\/\//.test(v)) props[key] = cleanUrl(v);
  }
}

/* The first campaign that brought this visitor. */
function firstTouch(): Props {
  try {
    const saved = localStorage.getItem("st_first_touch");
    if (saved) return JSON.parse(saved) as Props;
    const query = new URLSearchParams(location.search);
    const touch: Props = {};
    for (const key of UTM) {
      const v = query.get(key);
      if (v) touch[`first_${key}`] = v.slice(0, 100);
    }
    if (Object.keys(touch).length) localStorage.setItem("st_first_touch", JSON.stringify(touch));
    return touch;
  } catch {
    return {};
  }
}

let gaReady = false;
let posthog: Promise<PostHog> | null = null;

function startGoogle() {
  if (!GA_ID || gaReady) return;
  gaReady = true;
  window.dataLayer = window.dataLayer ?? [];
  window.gtag = function () {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag("js", new Date());
  window.gtag("config", GA_ID, { send_page_view: false, page_location: cleanUrl(location.href), page_referrer: cleanUrl(document.referrer) });
}

function startPostHog() {
  if (!PH_KEY || posthog) return;
  posthog = import("posthog-js").then(({ default: ph }) => {
    ph.init(PH_KEY, {
      api_host: PH_HOST,
      person_profiles: "identified_only",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_heatmaps: false,
      capture_performance: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      before_send: (event) => {
        if (!event) return event;
        cleanProps(event.properties);
        cleanProps(event.$set);
        cleanProps(event.$set_once);
        return event;
      },
    });
    return ph;
  });
}

/* Public pages where a link to /register is a free trial button. On the sign-in and sign-up pages it is not. */
export const isMarketingPage = (path: string) =>
  isPublicPage(path) && path !== "/login" && path !== "/register" && !path.startsWith("/register/");

export function setTrackingForPath(path: string): boolean {
  const on = isPublicPage(path);
  if (GA_ID) (window as unknown as Record<string, boolean>)[`ga-disable-${GA_ID}`] = !on;
  if (on) {
    startGoogle();
    startPostHog();
  }
  return on;
}

export function track(name: string, props: Props = {}) {
  if (typeof window === "undefined") return;
  const data = { ...firstTouch(), ...props };
  window.gtag?.("event", name, { ...data, page_location: cleanUrl(location.href), page_referrer: cleanUrl(document.referrer) });
  const phName = name === "page_view" ? "$pageview" : name;
  const url = location.href;
  posthog?.then((ph) => ph.capture(phName, { ...data, $current_url: url, $pathname: new URL(url).pathname })).catch(() => {});
}

/* Call once, right after a brand new account is created. Not for logins or invited team members. */
export function trackTrialCompleted(method: "email" | "google" | "microsoft" | "apple") {
  track("trial_completed", { method });
}
