import type { ReactNode } from "react";
import type { Snippet } from "@onden/markdown";
import "./SnippetText.css";

/**
 * A search snippet (@onden/markdown snippet.ts: plain text + highlight
 * ranges, from the server and from every local search alike). The ranges
 * become <mark> elements; the text is only ever text nodes, never parsed as
 * HTML, so a note containing `&`, `<` or markup (RSS, agents, imports) shows
 * exactly what it says.
 *
 * `oneLine` is for a row that shows the snippet on a single clipped line: the
 * line keeps the first match visible, giving up the words before it first
 * ("…" at the front) and only then the words after it. The same text, the same
 * marks; a line that fits is unchanged.
 */
export function SnippetText({ snippet, markClassName, oneLine }: { snippet: Snippet; markClassName?: string; oneLine?: boolean }) {
  const { text, ranges } = snippet;
  const out: ReactNode[] = [];
  let last = 0;
  for (const [start, end] of ranges) {
    // Ranges are sorted and disjoint by contract; a bad one is skipped rather
    // than repeating or reordering text.
    if (start < last || end <= start || end > text.length) continue;
    if (start > last) out.push(text.slice(last, start));
    out.push(<mark key={start} className={markClassName}>{text.slice(start, end)}</mark>);
    last = end;
  }
  if (last < text.length) out.push(text.slice(last));
  // The first mark, and the text before it, are the first one or two nodes.
  const at = out.findIndex((node) => typeof node !== "string");
  if (!oneLine || at < 0) return <>{out}</>;
  return (
    <span className="snippet-line">
      <span className="snippet-line-head">
        {at > 0 && <span className="snippet-line-lead"><span>{out.slice(0, at)}</span></span>}
        {out[at]}
      </span>
      <span className="snippet-line-tail">{out.slice(at + 1)}</span>
    </span>
  );
}
