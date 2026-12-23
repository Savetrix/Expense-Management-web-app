import Link from "next/link";
import type { ReactNode } from "react";

import type { Rich } from "@/content/compare";

// Renders the small markup used in src/content/compare.ts: **bold**, *italic*
// and [link text](address). Addresses starting with http are other companies'
// pages: they open in a new tab with rel="noopener nofollow". Everything else is
// a ScanTrix page and gets a normal link.

const TOKEN = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export const LINK_CLASS =
  "text-[color:var(--lp-teal-700)] underline decoration-[color:var(--lp-teal)]/50 underline-offset-2 transition-colors hover:text-trust-navy hover:decoration-trust-navy";

export function RichText({ text }: { text: Rich }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = at;
    if (m[1] !== undefined) {
      out.push(
        <strong key={key} className="font-bold text-trust-navy">
          {m[1]}
        </strong>,
      );
    } else if (m[2] !== undefined) {
      out.push(<em key={key}>{m[2]}</em>);
    } else {
      const [label, href] = [m[3], m[4]];
      out.push(
        /^https?:\/\//.test(href) ? (
          <a key={key} href={href} target="_blank" rel="noopener nofollow" className={LINK_CLASS}>
            {label}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <Link key={key} href={href} className={LINK_CLASS}>
            {label}
          </Link>
        ),
      );
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
