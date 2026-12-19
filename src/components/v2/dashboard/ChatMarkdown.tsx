import { Fragment, type ReactNode } from "react";

// The chat's answers as paragraphs and lists (30 Nov). The model writes
// "- item" / "1. item" lines, "### heading" lines and **bold**; everything is
// built as React elements, so no HTML from an answer is ever injected.

function inline(text: string, key: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.length > 4 && part.startsWith("**") && part.endsWith("**") ? (
      <strong key={`${key}-${i}`} className="font-semibold">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <Fragment key={`${key}-${i}`}>{part}</Fragment>
    ),
  );
}

type List = { ordered: boolean; items: string[] };

export function ChatMarkdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: List | null = null;

  const flushPara = () => {
    if (para.length === 0) return;
    const k = `p${blocks.length}`;
    blocks.push(<p key={k}>{para.flatMap((line, i) => [i > 0 ? <br key={`${k}-br${i}`} /> : null, ...inline(line, `${k}-${i}`)])}</p>);
    para = [];
  };
  const flushList = () => {
    const current = list;
    if (!current) return;
    const k = `l${blocks.length}`;
    const items = current.items.map((item, i) => <li key={`${k}-${i}`}>{inline(item, `${k}-${i}`)}</li>);
    const className = `flex flex-col gap-[var(--space-xs)] pl-[var(--space-lg)] marker:text-content-primary/50 ${current.ordered ? "list-decimal" : "list-disc"}`;
    blocks.push(current.ordered ? <ol key={k} className={className}>{items}</ol> : <ul key={k} className={className}>{items}</ul>);
    list = null;
  };

  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]);
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push(
        <p key={`h${blocks.length}`} className="font-semibold">
          {inline(heading[1], `h${blocks.length}`)}
        </p>,
      );
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className="flex flex-col gap-[var(--space-sm)] break-words">{blocks}</div>;
}
