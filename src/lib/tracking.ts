import type { PostHog } from "posthog-js";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

type Props = Record<string, string>;

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: unknown;
  loaded: boolean;
  version: string;
  disablePushState: boolean;
  allowDuplicatePageViews: boolean;
};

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

const META_PIXEL_ID = "1368149188846081";

/* The pixel sends the full address, and we can't clean it. So an address may only hold campaign values:
   anything else (inviteToken, email, or a value nobody has thought of yet) keeps the pixel off. */
function isSafeForMeta(url: URL) {
  return (
    isPublicPage(url.pathname) &&
    [...url.searchParams].every(([key, value]) => (KEEP.includes(key) || key === "utm_id") && !value.includes("@")) &&
    !/[=@]|%40/i.test(url.hash)
  );
}

/* The pixel also sends the previous address, so when that was one of ours it must be safe too. */
export function canSendToMeta(href: string, referrer: string): boolean {
  try {
    const here = new URL(href);
    if (!isSafeForMeta(here)) return false;
    if (!referrer) return true;
    const from = new URL(referrer);
    return from.origin !== here.origin || isSafeForMeta(from);
  } catch {
    return false;
  }
}

let metaPixel: Promise<Fbq> | null = null;

function loadMetaPixel(): Promise<Fbq> {
  metaPixel ??= new Promise((resolve, reject) => {
    const fbq = ((...args: unknown[]) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    }) as Fbq;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    // Without this the pixel sends a PageView by itself on every page change, signed-in pages included.
    fbq.disablePushState = true;
    // We send one PageView per public page ourselves; the pixel would drop all but the first.
    fbq.allowDuplicatePageViews = true;
    // Without this it also sends button clicks and page details by itself, with the full address.
    fbq("set", "autoConfig", false, META_PIXEL_ID);
    fbq("init", META_PIXEL_ID);
    window.fbq = window._fbq = fbq;
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://connect.facebook.net/en_US/fbevents.js";
    script.onload = () => resolve(fbq);
    script.onerror = reject; // Blocked by an ad blocker, for example.
    document.head.appendChild(script);
  });
  return metaPixel;
}

/* The only way to send anything to Meta. */
export function trackMeta(event: "PageView" | "Lead") {
  const safe = () => canSendToMeta(location.href, document.referrer);
  if (typeof window === "undefined" || !safe()) return;
  // Checked again after loading: the visitor may have moved to a private address by then.
  loadMetaPixel()
    .then((fbq) => {
      if (safe()) fbq("track", event);
    })
    .catch(() => {});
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
