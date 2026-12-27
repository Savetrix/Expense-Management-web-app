import Link from "next/link";
import type { ReactNode } from "react";

import type { Rich } from "@/content/compare";

// Renders the small markup used in src/content/compare.ts: **bold**, *italic*
// [link text](address) for ScanTrix pages, and [^key], a footnote number that
// jumps to the page's "Sources" list. Other companies' pages are linked only from
// that list. `sources` holds the page's source keys in footnote order.

const TOKEN = /\*\*(.+?)\*\*|\*(.+?)\*|\[\^([^\]]+)\]|\[([^\]]+)\]\(([^)\s]+)\)/g;

export const LINK_CLASS =
  "text-[color:var(--lp-teal-700)] underline decoration-[color:var(--lp-teal)]/50 underline-offset-2 transition-colors hover:text-trust-navy hover:decoration-trust-navy";

export function RichText({ text, sources = [] }: { text: Rich; sources?: readonly string[] }) {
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
    } else if (m[3] !== undefined) {
      const n = sources.indexOf(m[3]) + 1;
      out.push(
        <sup key={key} className="lp-cite">
          <a href={`#source-${n}`} aria-label={`Source ${n}`}>
            [{n}]
          </a>
        </sup>,
      );
    } else {
      out.push(
        <Link key={key} href={m[5]} className={LINK_CLASS}>
          {m[4]}
        </Link>,
      );
    }
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
