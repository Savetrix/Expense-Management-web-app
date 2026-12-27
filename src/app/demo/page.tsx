import type { Metadata } from "next";
import { notFound } from "next/navigation";

import DemoBooking from "@/components/DemoBooking";
import "@/components/landing/lp2.css";
import { LP2_FONTS } from "@/components/landing/fonts";
import { CALENDLY_URL } from "@/components/landing/links";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { SiteHeader } from "@/components/landing/SiteHeader";

// Setting NEXT_PUBLIC_CALENDLY_URL switches on this page, its footer link and its
// sitemap entry together. While it is empty, the page is "not found".
export const metadata: Metadata = {
  title: "Book a demo · ScanTrix",
  description: "Book a short call to see how ScanTrix handles bills, bank lines and receipts at month end.",
  alternates: { canonical: "/demo" },
};

export default function DemoPage() {
  if (!CALENDLY_URL) notFound();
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
            <div className="demo-cal">
              <DemoBooking />
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
