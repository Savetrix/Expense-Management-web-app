"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GA_ID, isMarketingPage, setTrackingForPath, track, trackMeta } from "../lib/tracking";

export default function Tracking() {
  const path = usePathname() ?? "/";
  const last = useRef("");
  const [load, setLoad] = useState(false);

  useEffect(() => {
    if (last.current === path) return;
    last.current = path;
    if (!setTrackingForPath(path)) return;
    // Once per visit: load the Google script on the first public page.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoad(true);
    track("page_view");
    trackMeta("PageView");
  }, [path]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      // data-not-trial marks links that go to /register but aren't trial buttons ("Claude connector").
      if (!link || !isMarketingPage(location.pathname) || link.hasAttribute("data-not-trial")) return;
      const url = new URL(link.href, location.href);
      if (url.origin === location.origin && url.pathname === "/register") track("trial_started", { from_page: location.pathname });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return load && GA_ID ? <Script src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`} strategy="afterInteractive" /> : null;
}
