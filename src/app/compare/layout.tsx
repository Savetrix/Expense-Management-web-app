import "@/components/landing/lp2.css";
import { LP2_FONTS } from "@/components/landing/fonts";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { SiteHeader } from "@/components/landing/SiteHeader";

// Same shell as /blog and /ebooks: marketing pages, outside the (app) route
// group, rendered to plain server HTML.
export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="lp-root lp-blog flex min-h-screen flex-col">
      <div className={`lp2 lp2-chrome ${LP2_FONTS}`}>
        <SiteHeader />
      </div>
      <main className="flex-1">{children}</main>
      <div className={`lp2 lp2-chrome ${LP2_FONTS}`}>
        <SiteFooter />
      </div>
    </div>
  );
}
