import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ComparisonTemplate } from "@/components/compare/ComparisonTemplate";
import { COMPARE_PUBLISHED, COMPARISONS, faqIsReady, findComparison, plainText } from "@/content/compare";
import { SITE_URL, breadcrumbJsonLd, jsonLdScriptProps } from "@/lib/seo";

// /compare/dext, /compare/hubdoc, /compare/autoentry: built at build time from
// src/content/compare.ts. Any other slug is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return COMPARISONS.map((c) => ({ slug: c.slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const c = findComparison((await params).slug);
  if (!c) return {};
  const path = `/compare/${c.slug}`;
  return {
    title: c.metaTitle,
    description: c.metaDescription,
    alternates: { canonical: path },
    robots: COMPARE_PUBLISHED ? undefined : { index: false, follow: true },
    openGraph: { type: "article", url: path, title: c.metaTitle, description: c.metaDescription },
    twitter: { card: "summary_large_image", title: c.metaTitle, description: c.metaDescription },
  };
}

export default async function ComparisonPage({ params }: Props) {
  const c = findComparison((await params).slug);
  if (!c) notFound();
  const path = `/compare/${c.slug}`;

  return (
    <>
      <script
        {...jsonLdScriptProps(
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Compare", path: "/compare" },
            { name: `ScanTrix vs ${c.competitor}`, path },
          ]),
        )}
      />
      {faqIsReady(c) && (
        // The same questions and answers the page shows, markup removed.
        <script
          {...jsonLdScriptProps({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "@id": `${SITE_URL}${path}#faq`,
            mainEntity: c.faqs.items.map((f) => ({
              "@type": "Question",
              name: f.question,
              acceptedAnswer: { "@type": "Answer", text: plainText(f.answer) },
            })),
          })}
        />
      )}
      <ComparisonTemplate c={c} />
    </>
  );
}
