import type { MetadataRoute } from "next";

import { CALENDLY_URL } from "@/components/landing/links";
import { COMPARE_PUBLISHED, COMPARISONS } from "@/content/compare";
import { EBOOKS } from "@/content/ebooks";
import { getAllPosts } from "@/lib/blog";
import { absoluteUrl } from "@/lib/seo";

// Only genuinely indexable URLs belong here. Listing a noindex page in a
// sitemap asks a crawler to fetch something it is then told to drop, which is
// how a sitemap loses the crawler's trust. The homepage, the FAQ, the blog index
// and every published post; drafts never appear (getAllPosts excludes them).
//
// Post dates are the post's own publish/update date, never the build time: a
// lastModified that changes on every deploy teaches crawlers to ignore it.
export default function sitemap(): MetadataRoute.Sitemap {
  const posts = getAllPosts();
  const changed = (post: (typeof posts)[number]) => post.updatedAt ?? post.publishedAt;
  // The index changes whenever any post does, including a revision to an old one.
  const lastBlogChange = posts.map(changed).sort().at(-1);

  return [
    {
      url: absoluteUrl("/"),
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: absoluteUrl("/faq"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    ...(lastBlogChange
      ? [
          {
            url: absoluteUrl("/blog"),
            lastModified: new Date(`${lastBlogChange}T00:00:00Z`),
            changeFrequency: "weekly" as const,
            priority: 0.8,
          },
        ]
      : []),
    // The e-books index and each e-book that has an in-site reading page.
    {
      url: absoluteUrl("/ebooks"),
      lastModified: new Date("2026-10-23T00:00:00Z"),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    },
    ...EBOOKS.filter((book) => book.body).map((book) => ({
      url: absoluteUrl(`/ebooks/${book.slug}`),
      lastModified: new Date("2026-10-23T00:00:00Z"),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    // The demo page exists only once its booking calendar is set.
    ...(CALENDLY_URL
      ? [{ url: absoluteUrl("/demo"), changeFrequency: "yearly" as const, priority: 0.6 }]
      : []),
    // The comparison pages, only once COMPARE_PUBLISHED is on (src/content/compare.ts).
    ...(COMPARE_PUBLISHED
      ? ["/compare", ...COMPARISONS.map((c) => `/compare/${c.slug}`)].map((path) => ({
          url: absoluteUrl(path),
          changeFrequency: "monthly" as const,
          priority: 0.6,
        }))
      : []),
    {
      url: absoluteUrl("/privacy-policy"),
      lastModified: new Date("2026-10-12T00:00:00Z"),
      changeFrequency: "yearly" as const,
      priority: 0.3,
    },
    {
      url: absoluteUrl("/terms-and-conditions"),
      lastModified: new Date("2026-10-12T00:00:00Z"),
      changeFrequency: "yearly" as const,
      priority: 0.3,
    },
    {
      url: absoluteUrl("/delete-account"),
      lastModified: new Date("2026-12-30T00:00:00Z"),
      changeFrequency: "yearly" as const,
      priority: 0.3,
    },
    ...posts.map((post) => ({
      url: absoluteUrl(post.href),
      lastModified: new Date(`${changed(post)}T00:00:00Z`),
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
  ];
}
