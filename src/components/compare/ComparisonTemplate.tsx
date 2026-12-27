import Link from "next/link";
import { ChevronRight, List } from "lucide-react";

import { CategoryChip } from "@/components/blog/PostCard";
import { SignupLink } from "@/components/blog/SignupLink";
import { LP2_FONTS } from "@/components/landing/fonts";
import { sourcesOf, type Block, type Comparison, type CompareTable, type Section } from "@/content/compare";

import { RichText } from "./RichText";

// The one template behind /compare/dext, /compare/hubdoc and /compare/autoentry.
// It follows the blog post page (src/app/blog/[slug]/page.tsx): the same header,
// the same `.lp-prose` article text and tables, and the same "On this page"
// column. All text comes from src/content/compare.ts.
//
// Buttons are the homepage's primary button (`.pbtn`, green with the teal
// arrow), not the blog's navy one. Section order is fixed here; optional
// sections (definitions, cost, other comparisons) are skipped when a page's
// data leaves them out.

/** The homepage's primary button. `.pbtn` is styled under `.lp2`; a
 *  `display: contents` wrapper brings in its tokens without adding a box. */
function TrialButton() {
  return (
    <span className={`lp2 contents ${LP2_FONTS}`}>
      <SignupLink className="pbtn">
        <span>Start free trial</span>
        <span className="pbtn-c" aria-hidden="true">
          <svg className="a1" width={16} height={16}>
            <use href="#ic-arrow" />
          </svg>
          <svg className="a2" width={16} height={16}>
            <use href="#ic-arrow" />
          </svg>
        </span>
      </SignupLink>
    </span>
  );
}

// The blog's table. On a phone, `.lp-compare` (globals.css) turns each row into
// a card: the row's label on top, then each answer under its column name (from
// data-label), so the page never scrolls sideways. The explicit roles keep
// the table's meaning that `display: block` removes in some browsers.
function Table({ table, cited }: { table: CompareTable; cited: readonly string[] }) {
  // Prices and counts: on a phone, each value sits beside its label.
  const short = table.rows.every((row) => row.slice(1).every((value) => value.length <= 12));
  return (
    <div className={`lp-prose-table lp-compare ${short ? "lp-compare-short" : ""}`}>
      <table role="table">
        <caption className="sr-only">{table.caption}</caption>
        <thead role="rowgroup">
          <tr role="row">
            {table.head.map((h, i) => (
              <th role="columnheader" key={i} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {table.rows.map((row, r) => (
            <tr role="row" key={r}>
              {row.map((value, i) =>
                i === 0 ? (
                  <th role="rowheader" key={i} scope="row">
                    <RichText text={value} sources={cited} />
                  </th>
                ) : (
                  <td role="cell" key={i} data-label={table.head[i]}>
                    <RichText text={value} sources={cited} />
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockView({ block, cited }: { block: Block; cited: readonly string[] }) {
  if ("p" in block) {
    return (
      <p>
        <RichText text={block.p} sources={cited} />
      </p>
    );
  }
  if ("note" in block) {
    return (
      <p className="text-[14px] leading-relaxed">
        <RichText text={block.note} sources={cited} />
      </p>
    );
  }
  if ("list" in block) {
    return (
      <ul>
        {block.list.map((item, i) => (
          <li key={i}>
            <RichText text={item} sources={cited} />
          </li>
        ))}
      </ul>
    );
  }
  return <Table table={block.table} cited={cited} />;
}

function TableOfContents({ headings, idPrefix }: { headings: { id: string; text: string }[]; idPrefix: string }) {
  return (
    <ol className="flex flex-col gap-1 border-l border-border">
      {headings.map((heading) => (
        <li key={`${idPrefix}-${heading.id}`}>
          <a
            href={`#${heading.id}`}
            className="-ml-px block border-l-2 border-transparent py-1.5 pl-4 text-[13.5px] leading-snug text-[color:var(--lp-ink-2)] transition-colors hover:border-[color:var(--lp-teal)] hover:text-trust-navy"
          >
            {heading.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

export function ComparisonTemplate({ c }: { c: Comparison }) {
  const sources = sourcesOf(c);
  const cited = sources.map((source) => source.key);
  const slots: [string, Section | undefined][] = [
    ["what", c.definitions],
    ["side-by-side", c.sideBySide],
    ["why", c.whyChoose],
    ["cost", c.cost],
    ["month-end", c.monthEnd],
    ["when", c.competitorBetter],
    ["other-tools", c.otherComparisons],
  ];
  const sections = slots.filter((entry): entry is [string, Section] => Boolean(entry[1]));
  const headings = [
    ...sections.map(([id, section]) => ({ id, text: section.heading })),
    { id: "questions", text: c.faqs.heading },
    ...(sources.length > 0 ? [{ id: "sources", text: "Sources" }] : []),
  ];

  return (
    <article>
      <header className="border-b border-border bg-[color:var(--lp-soft)]">
        <div className="mx-auto max-w-6xl px-5 pb-12 pt-10 sm:px-8 sm:pb-14 sm:pt-12">
          <nav aria-label="Breadcrumb">
            <ol className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[color:var(--lp-ink-2)]">
              <li>
                <Link href="/" className="hover:text-trust-navy">
                  Home
                </Link>
              </li>
              <li aria-hidden>
                <ChevronRight size={14} />
              </li>
              <li>
                <Link href="/compare" className="hover:text-trust-navy">
                  Compare
                </Link>
              </li>
              <li aria-hidden>
                <ChevronRight size={14} />
              </li>
              <li aria-current="page" className="text-trust-navy">
                ScanTrix vs {c.competitor}
              </li>
            </ol>
          </nav>

          <div className="mt-8 max-w-3xl">
            <CategoryChip category="Comparison" />
            <h1 className="mt-4 text-balance text-[clamp(2rem,4.6vw,3.1rem)] font-bold leading-[1.08] tracking-[-0.025em] text-trust-navy">
              {c.h1}
            </h1>
            <p className="mt-5 text-[18px] leading-relaxed text-[color:var(--lp-ink-2)]">
              <RichText text={c.shortAnswer} sources={cited} />
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
              <TrialButton />
              {c.ctaNote && (
                <p className="text-[13.5px] font-medium text-[color:var(--lp-ink-2)]">{c.ctaNote}</p>
              )}
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-12 px-5 py-12 sm:px-8 sm:py-14 lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-16">
        <div className="min-w-0">
          {/* <details> needs no JavaScript, so the contents work for every reader. */}
          <details className="mb-10 rounded-2xl border border-border bg-surface p-5 lg:hidden">
            <summary className="flex cursor-pointer items-center gap-2 text-[14px] font-semibold text-trust-navy">
              <List size={16} aria-hidden /> On this page
            </summary>
            <div className="mt-4">
              <TableOfContents headings={headings} idPrefix="mobile" />
            </div>
          </details>

          <div className="lp-prose">
            {sections.map(([id, section]) => (
              <section key={id} aria-labelledby={id}>
                <h2 id={id}>{section.heading}</h2>
                {section.blocks.map((block, i) => (
                  <BlockView key={i} block={block} cited={cited} />
                ))}
              </section>
            ))}

            <section aria-labelledby="questions">
              <h2 id="questions">{c.faqs.heading}</h2>
              {c.faqs.items.map((f, i) => (
                <div key={i}>
                  <h3>{f.question}</h3>
                  <p>
                    <RichText text={f.answer} sources={cited} />
                  </p>
                </div>
              ))}
            </section>
          </div>

          <section
            aria-labelledby="closing"
            className="mt-14 max-w-[44rem] rounded-3xl border border-border bg-[color:var(--lp-soft)] px-6 py-10 text-center sm:px-10"
          >
            <h2
              id="closing"
              className="text-[clamp(1.45rem,2.6vw,1.75rem)] font-bold leading-tight tracking-[-0.02em] text-trust-navy"
            >
              {c.closing.heading}
            </h2>
            {c.closing.text && (
              <p className="mx-auto mt-3 max-w-lg text-[17px] leading-relaxed text-[color:var(--lp-ink-2)]">
                <RichText text={c.closing.text} sources={cited} />
              </p>
            )}
            <div className="mt-7 flex justify-center">
              <TrialButton />
            </div>
          </section>

          <div className="lp-prose mt-8">
            {c.closing.readNext && (
              <p>
                <RichText text={c.closing.readNext} sources={cited} />
              </p>
            )}
            {sources.length > 0 && (
              <section aria-labelledby="sources">
                <h2 id="sources">Sources</h2>
                <p className="text-[14px] leading-relaxed">Checked on {c.sourcesChecked}.</p>
                <ol className="lp-sources">
                  {sources.map((source, i) => (
                    <li key={source.key} id={`source-${i + 1}`}>
                      {source.publisher}:{" "}
                      <a href={source.url} rel="nofollow">
                        {source.title}
                      </a>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {c.closing.disclaimer && (
              <p className="text-[14px] leading-relaxed">
                <RichText text={c.closing.disclaimer} sources={cited} />
              </p>
            )}
          </div>
        </div>

        <aside className="hidden lg:block" aria-label="On this page">
          <div className="sticky top-24 flex flex-col gap-8">
            <div>
              <p className="text-[12px] font-semibold uppercase tracking-[0.16em] text-[color:var(--lp-ink-2)]">
                On this page
              </p>
              <div className="mt-4">
                <TableOfContents headings={headings} idPrefix="desktop" />
              </div>
            </div>
          </div>
        </aside>
      </div>
    </article>
  );
}
