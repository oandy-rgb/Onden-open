// One slide, drawn: the 1920×1080 canvas scaled to its box (docs/architecture/
// proposals/slides-2026-10-31.md §5). The view's big picture, its thumbnails and
// the full-screen player all draw this component, so what is seen on the page is
// what is played. The words come from the page; `render` draws Markdown (the
// caller decides which notes its [[links]] resolve to).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DECK_CANVAS, DECK_MIN_BODY_PX } from "@onden/site/look";
import { observeSize } from "../../lib/observeSize";
import { arrangeSlide } from "./arrange";
import { growLevel, hasTable, splitStat, splitStep, itemsOf } from "./layouts";
import { notShown, overflowsWide, type NotShown } from "./fit";
import type { LayoutId, Page } from "./pages";
import { emLength, type SlideBlock } from "./analyze";
import "./slideView.css";

export type SlideFit = NotShown & {
  /** The body went one level smaller to fit (step one). */
  shrunk: boolean;
};

type Props = {
  page: Page;
  layout: LayoutId;
  /** The theme's CSS variables (useDeckLook). */
  vars: Record<string, string>;
  render: (markdown: string) => ReactNode;
  /** Said once the slide has been measured (the picker shows the hints). */
  onFit?: (fit: SlideFit) => void;
  className?: string;
};

/** A table cell this short never wraps (a Chinese word is never one character a line); only a long sentence does. */
const SHORT_CELL_EM = 16;
/** The size ladder's lowest level: -1 is one level smaller (step one of 放不下); a table may go one more, down to the deck's smallest readable body size. */
const lowestLevel = (table: boolean) => (table ? -2 : -1);

type Relax = 0 | 1 | 2;
/** A formula written on one line is drawn like a fenced one (centred, full size), not as a few inline characters. */
const drawnMarkdown = ({ kind, markdown }: SlideBlock) => (kind === "math" ? markdown.replace(/^\$\$[ \t]*([^\n]+?)[ \t]*\$\$$/, "$$$$\n$1\n$$$$") : markdown);
const joined = (blocks: readonly SlideBlock[]) => blocks.map(drawnMarkdown).join("\n\n");

function Title({ page, tag: Tag = "h2" }: { page: Page; tag?: "h1" | "h2" }) {
  return page.parts.heading ? <Tag className="sv-title">{page.parts.heading}</Tag> : null;
}

/** The layout's content. Any layout takes any page: what a layout needs and the page lacks is made from what it has,
 *  and what it has no place for is what arrangeSlide answers as left off. */
function Layout({ page, layout, grow, render }: { page: Page; layout: LayoutId; grow: number; render: Props["render"] }) {
  const { parts } = page;
  const { lead, figure, main, blocks, items, sides } = arrangeSlide(layout, parts);
  // A slide with little on it grows its words and centres them (growLevel); 0 draws as before.
  const grown = grow > 0 ? ` sv-grow sv-grow-${grow}` : "";
  switch (layout) {
    case "cover":
      return <div className="sv-center sv-fit"><Title page={page} tag="h1" />{lead && <div className="sv-sub">{render(lead)}</div>}</div>;
    case "section":
      return (
        <div className="sv-center sv-fit">
          {parts.statement
            ? <>{parts.heading && <h2 className="sv-kicker">{parts.heading}</h2>}<div className="sv-statement">{render(parts.statement)}</div></>
            : <><Title page={page} tag="h1" />{lead && <div className="sv-sub">{render(lead)}</div>}</>}
        </div>
      );
    case "fullImage":
      return (
        <>
          {figure && <div className="sv-bleed">{render(figure.markdown)}</div>}
          <div className="sv-over"><Title page={page} tag="h1" />{lead && <div className="sv-sub">{render(lead)}</div>}</div>
        </>
      );
    case "media": {
      const alone = !lead && blocks.length === 0;
      return (
        <>
          <Title page={page} />
          <div className={`sv-media${alone ? " sv-media-alone" : ""}`}>
            {figure && <figure className="sv-figure">{render(figure.markdown)}</figure>}
            {!alone && <div className="sv-body sv-fit">{lead && render(lead)}{blocks.length > 0 && render(joined(blocks))}</div>}
          </div>
        </>
      );
    }
    case "quote":
      return (
        <div className="sv-center sv-quote">
          {parts.heading && <h2 className="sv-kicker">{parts.heading}</h2>}
          <div className="sv-quote-text sv-fit">{render(main?.markdown ?? (joined(parts.body) || lead || ""))}</div>
          {blocks.length > 0 && <div className="sv-attribution">{render(joined(blocks))}</div>}
        </div>
      );
    case "compare":
      return (
        <>
          <Title page={page} />
          <div className={`sv-cols sv-fit${grown}`}>
            <div className="sv-col">{render(joined(sides[0]))}</div>
            <div className="sv-col">{render(joined(sides[1]))}</div>
          </div>
        </>
      );
    case "three":
      return (
        <>
          <Title page={page} />
          <div className={`sv-cards sv-fit${grown}`}>
            {items.map((item, i) => <div className="sv-card" key={i}><span className="sv-card-n">{i + 1}</span>{render(item)}</div>)}
          </div>
        </>
      );
    case "stat":
      return (
        <>
          <Title page={page} />
          <div className="sv-stats sv-fit">
            {items.map((item, i) => {
              const { figure: number, caption } = splitStat(item);
              return <div className={`sv-stat${number ? "" : " sv-stat-solo"}`} key={i}>{number && <div className="sv-figure-big">{number}</div>}<div className="sv-stat-caption">{caption}</div></div>;
            })}
          </div>
        </>
      );
    case "timeline":
      return (
        <>
          <Title page={page} />
          <ol className="sv-steps sv-fit">
            {items.map((item, i) => {
              const { when, what } = splitStep(item);
              return <li key={i}><span className="sv-when">{when || i + 1}</span><span className="sv-what">{what}</span></li>;
            })}
          </ol>
        </>
      );
    case "codeMath":
      return (
        <>
          <Title page={page} />
          <div className="sv-code sv-fit">{main ? render(drawnMarkdown(main)) : lead && render(lead)}</div>
          {blocks.length > 0 && <div className="sv-caption">{render(joined(blocks))}</div>}
        </>
      );
    case "bullets":
    case "text":
    default: {
      const table = hasTable(parts);
      // A table is never cut into two columns, and takes the slide's whole width, not a paragraph's line length.
      const long = layout === "bullets" && !table && itemsOf(blocks).length > 6;
      // 條列 always shows its items as a list: a page of plain lines gets one bullet per line, its marks (bold, links) kept.
      const asList = layout === "bullets" && blocks.length > 0 && blocks.every((block) => block.kind === "paragraph");
      const bodyMarkdown = asList
        ? blocks.flatMap((block) => block.markdown.split("\n")).map((line) => line.trim()).filter(Boolean).map((line) => `- ${line}`).join("\n")
        : joined(blocks);
      return (
        <>
          <Title page={page} />
          <div className={`sv-body sv-fit${long ? " sv-two" : ""}${layout === "text" && !table ? " sv-measure" : ""}${table ? " sv-has-table" : ""}${grown}`}>
            {lead && render(lead)}{blocks.length > 0 && render(bodyMarkdown)}
          </div>
        </>
      );
    }
  }
}

export default function SlideView({ page, layout, vars, render, onFit, className }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.25);
  // False while the slide sits in something not drawn yet (the full-screen player's <dialog> opens after its content
  // mounts): nothing can be measured then, so the measuring below runs again once the frame has a size.
  const [shown, setShown] = useState(false);
  // The size ladder: a slide with little on it starts grown (growLevel: 2 or 1), and each time it measures too full it
  // steps one level down — through the body size to step one of 放不下 (-1, the body one level smaller). Reset
  // whenever what is drawn changes.
  const grow = growLevel(layout, page.parts);
  // The words themselves are in the key (not their count): a slide shrunk to fit grows back when text is cut.
  const drawn = `${page.key}|${layout}|${grow}|${joined(page.parts.body)}|${page.parts.heading}|${page.parts.statement}|${page.parts.subtitle}`;
  // `relax`, for a table still too WIDE at the smallest size: 1 lets its short cells wrap too, 2 lets a word with no
  // break point (an address) break anywhere. Too tall is never helped by either, so only a horizontal overflow takes them.
  const [sized, setSized] = useState<{ drawn: string; level: number; relax: Relax }>({ drawn, level: grow, relax: 0 });
  const level = sized.drawn === drawn ? sized.level : grow;
  const relax: Relax = sized.drawn === drawn ? sized.relax : 0;
  const shrunk = level < 0;
  const table = hasTable(page.parts);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => { setShown(el.clientWidth > 0); if (el.clientWidth > 0) setScale(el.clientWidth / DECK_CANVAS.width); };
    measure();
    return observeSize(el, measure);
  }, []);

  // The theme's variables and the zoom are set on the canvas as properties (as SiteScope does), before it is measured.
  useLayoutEffect(() => {
    const host = canvas.current;
    if (!host) return;
    for (const [name, value] of Object.entries(vars)) host.style.setProperty(name, value);
    host.style.setProperty("--sv-scale", String(scale));
    host.style.setProperty("--sv-min-body", `${DECK_MIN_BODY_PX}px`);
  }, [vars, scale]);

  // A picture, a diagram or a font that arrives after the first measuring changes the sizes: measure again then.
  const [arrived, setArrived] = useState(0);
  const reported = useRef("");
  useEffect(() => {
    const host = canvas.current;
    if (!host) return;
    let live = true;
    const again = () => { if (live) setArrived((n) => n + 1); };
    host.addEventListener("load", again, true); // `load` does not bubble
    const watch = new MutationObserver(again);
    watch.observe(host, { childList: true, subtree: true });
    void host.ownerDocument.fonts?.ready.then(again);
    return () => { live = false; host.removeEventListener("load", again, true); watch.disconnect(); };
  }, []);

  useLayoutEffect(() => {
    const host = canvas.current;
    if (!host) return;
    for (const cell of host.querySelectorAll<HTMLElement>("th, td")) cell.classList.toggle("sv-nowrap", relax === 0 && emLength(cell.textContent ?? "") <= SHORT_CELL_EM);
    const missed = notShown(host, page.parts);
    const crowded = missed.overflow;
    if (crowded && level > lowestLevel(table)) { setSized({ drawn, level: level - 1, relax }); return; }
    // At the smallest size and still too wide: wrapping the short cells may be what makes it fit (4 columns of 14
    // characters), then breaking an address (nothing else gives it a place to break).
    if (table && relax < 2 && [...host.querySelectorAll<HTMLElement>(".sv-fit")].some(overflowsWide)) { setSized({ drawn, level, relax: (relax + 1) as Relax }); return; }
    // Said only when the answer changed: the caller draws again on every report.
    const fit = { shrunk, ...missed };
    const said = JSON.stringify(fit);
    if (said === reported.current) return;
    reported.current = said;
    onFit?.(fit);
  // render is a new function each time its caller renders; what is drawn is `drawn`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, level, relax, vars, shown, arrived]);

  // Kept while only the measuring changes: a new `render` result remounts a diagram, which would change the canvas,
  // which would be measured again, for ever.
  const content = useMemo(() => <Layout page={page} layout={layout} grow={Math.max(level, 0)} render={render} />, [page, layout, level, render]);

  return (
    <div ref={frame} className={`sv-frame${className ? ` ${className}` : ""}`}>
      <div ref={canvas} className={`sv-canvas sv-l-${layout}${shrunk ? " sv-shrunk" : ""}${level <= -2 ? " sv-shrunk-2" : ""}`} data-layout={layout} data-relax={relax || undefined}>
        {content}
      </div>
    </div>
  );
}
