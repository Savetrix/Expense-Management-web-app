import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { SectionLabel } from "@/components/landing/primitives";
import { COMPARE_INDEX, COMPARE_PUBLISHED, COMPARISONS } from "@/content/compare";
import { breadcrumbJsonLd, jsonLdScriptProps } from "@/lib/seo";

export const metadata: Metadata = {
  title: COMPARE_INDEX.metaTitle,
  description: COMPARE_INDEX.metaDescription,
  alternates: { canonical: "/compare" },
  robots: COMPARE_PUBLISHED ? undefined : { index: false, follow: true },
  openGraph: {
    type: "website",
    url: "/compare",
    title: COMPARE_INDEX.h1,
    description: COMPARE_INDEX.metaDescription,
  },
};

export default function ComparePage() {
  return (
    <>
      <script
        {...jsonLdScriptProps(
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Compare", path: "/compare" },
          ]),
        )}
      />

      <div className="relative overflow-hidden border-b border-border bg-[color:var(--lp-soft)]">
        <div className="lp-dotgrid pointer-events-none absolute inset-0 opacity-70" aria-hidden />
        <header className="relative mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <SectionLabel>Compare</SectionLabel>
          <h1 className="mt-4 max-w-3xl text-[clamp(2.1rem,5vw,3.4rem)] font-bold leading-[1.05] tracking-[-0.03em] text-trust-navy">
            {COMPARE_INDEX.h1}
          </h1>
          <p className="mt-5 max-w-2xl text-[17px] leading-relaxed text-[color:var(--lp-ink-2)]">{COMPARE_INDEX.intro}</p>
        </header>
      </div>

      <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-16">
        <ul className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {COMPARISONS.map((c) => (
            <li key={c.slug}>
              <article className="group relative flex h-full flex-col rounded-2xl border border-border bg-surface p-6 shadow-sm transition-all hover:-translate-y-0.5 hover:border-[color:var(--lp-teal)] hover:shadow-md">
                <h2 className="text-[19px] font-bold leading-snug tracking-[-0.01em] text-trust-navy group-hover:text-[color:var(--lp-teal-700)]">
                  {/* The stretched ::after makes the whole card the link target. */}
                  <Link
                    href={`/compare/${c.slug}`}
                    className="after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[color:var(--lp-teal)]"
                  >
                    ScanTrix vs {c.competitor}
                  </Link>
                </h2>
                <p className="mt-2 flex-1 text-[14px] leading-relaxed text-[color:var(--lp-ink-2)]">{c.cardSummary}</p>
                <span className="mt-5 inline-flex items-center gap-1.5 text-[14px] font-semibold text-[color:var(--lp-teal-700)]">
                  Read the comparison
                  <ArrowRight
                    size={16}
                    strokeWidth={2.25}
                    aria-hidden
                    className="transition-transform group-hover:translate-x-0.5"
                  />
                </span>
              </article>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
