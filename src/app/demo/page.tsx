import type { Metadata } from "next";

import DemoBooking from "@/components/DemoBooking";
import "@/components/landing/lp2.css";
import { LP2_FONTS } from "@/components/landing/fonts";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { SiteHeader } from "@/components/landing/SiteHeader";

// The booking calendar shows once NEXT_PUBLIC_CALENDLY_URL is set. When it is,
// also add /demo to src/app/sitemap.ts and a "Book a demo" link to SiteFooter.
export const metadata: Metadata = {
  title: "Book a demo · ScanTrix",
  description: "Book a short call to see how ScanTrix handles bills, bank lines and receipts at month end.",
  alternates: { canonical: "/demo" },
};

export default function DemoPage() {
  return (
    <div className={`lp2 lp2-page ${LP2_FONTS}`}>
      <SiteHeader />
      <main>
        <section className="sec">
          <div className="wrap">
            <div className="sec-top">
              <h1 className="h2">
                Book a demo<i className="pd">.</i>
              </h1>
              <p className="lede">See how ScanTrix handles your bills, bank lines and receipts at month end.</p>
            </div>
            <DemoBooking />
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
