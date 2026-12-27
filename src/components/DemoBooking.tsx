"use client";

import { useEffect, useState } from "react";
import { track } from "../lib/tracking";

const CALENDLY = process.env.NEXT_PUBLIC_CALENDLY_URL ?? "";

export default function DemoBooking() {
  const [src, setSrc] = useState("");

  useEffect(() => {
    if (!CALENDLY) return;
    const url = new URL(CALENDLY);
    url.searchParams.set("embed_domain", location.hostname);
    url.searchParams.set("embed_type", "Inline");
    // Needs location.hostname, so it can only be set in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSrc(url.toString());
    let booked = false;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== "https://calendly.com" || booked) return;
      if ((e.data as { event?: string } | null)?.event !== "calendly.event_scheduled") return;
      booked = true;
      track("demo_booked");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return src ? <iframe src={src} title="Book a ScanTrix demo" style={{ width: "100%", height: 720, border: 0 }} /> : null;
}
