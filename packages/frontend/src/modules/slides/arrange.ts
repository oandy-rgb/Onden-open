// Which of a page's content each layout has a place for. SlideView draws from this and nothing else, so what is left
// off cannot drift from what is drawn.

import { embedLine, fenceScanner } from "@onden/markdown";
import { isFigure, itemText, plainWords, slideBlockText, type SlideBlock } from "./analyze";
import { itemsOf, sidesOf } from "./layouts";
import type { LayoutId, PageParts } from "./pages";

/** Something a layout does not put on the slide. `text` is all of it, readable without Markdown marks (a table's cells,
 *  a code block's lines); the screen shortens it or names it by its kind (leftOffWords), the notes hold it whole. */
export type LeftOff = { kind: SlideBlock["kind"] | "item"; text: string };

/** A page's content put into a layout's places; `left` is everything with no place. Content with a place that runs past
 *  the slide is a separate matter only the browser can answer (notShown asks both). */
type SlideArrangement = {
  /** The line under the title, or the page's one big sentence. */
  lead: string | null;
  /** A picture or embed with a place of its own. */
  figure?: SlideBlock;
  /** The block the layout is about: a quotation, a code block or formula. */
  main?: SlideBlock;
  /** The other blocks drawn: a body, a caption, an attribution. */
  blocks: SlideBlock[];
  /** Cards, numbers, steps. */
  items: string[];
  sides: [SlideBlock[], SlideBlock[]];
  left: LeftOff[];
};

const TABLE_RULE = /^\|?[\s:|-]*-[\s:|-]*\|?$/;
/** A table row as its cells; a ruling row is nothing. Any other line as it is. */
const tableRow = (line: string): string => {
  if (!line.startsWith("|")) return line;
  if (TABLE_RULE.test(line)) return "";
  return line.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => plainWords(cell.trim())).join("｜");
};

/** A code block's lines without its fences (or its indent). */
function codeLines(lines: readonly string[]): string[] {
  const scan = fenceScanner();
  const kinds = lines.map((line) => scan(line));
  return kinds[0] === "open" ? lines.filter((_, i) => kinds[i] === "inside") : lines.map((line) => line.replace(/^ {4}/, ""));
}
/** A line of pictures and embeds: a picture is its caption, else its address (an inline picture's address is the picture
 *  itself: nothing to read); an embed is the name it embeds. */
const figureLine = (line: string): string =>
  embedLine(line)?.target ?? line.replace(/!\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, (_, alt: string, url: string) => alt || (url.startsWith("data:") ? "" : url)).trim();

/** All of a block, as the words and lines a person reads. */
function wholeText(block: SlideBlock): string {
  const lines = block.markdown.split("\n");
  switch (block.kind) {
    case "code": return codeLines(lines).join("\n");
    case "math": return block.markdown.trim().replace(/^\$\$|\$\$$/g, "").trim();
    case "table": return lines.map((line) => tableRow(line.trim())).filter(Boolean).join("\n");
    case "image": case "embed": return lines.map(figureLine).filter(Boolean).join("\n");
    default: return slideBlockText(block);
  }
}
const leftBlock = (block: SlideBlock): LeftOff => ({ kind: block.kind, text: wholeText(block) });
const leftText = (kind: "paragraph" | "item", markdown: string): LeftOff => ({ kind, text: tableRow(itemText(markdown)) });

/** How many items each item layout has room for. */
const ITEM_PLACES = { three: 3, stat: 3, timeline: 6 } as const;

export function arrangeSlide(layout: LayoutId, parts: PageParts): SlideArrangement {
  const { body } = parts;
  // A page has a line under its title or a body, never both (partsOf).
  const lead = parts.statement ?? parts.subtitle;
  const out: SlideArrangement = { lead: null, blocks: [], items: [], sides: [[], []], left: [] };
  const leaveLead = () => { if (lead) out.left.push(leftText("paragraph", lead)); };
  // What item layouts read: the lists' items, else the lines of the text; whatever else the page holds has no place.
  const leaveNonItems = () => {
    const listed = body.some((block) => block.kind === "list");
    out.left.push(...body.filter((block) => (listed ? block.kind !== "list" : isFigure(block) || block.kind === "heading")).map(leftBlock));
    leaveLead();
  };
  switch (layout) {
    case "cover":
    case "section":
      out.lead = lead;
      out.left.push(...body.map(leftBlock));
      break;
    case "fullImage":
      out.figure = body.find(isFigure);
      // The title over the picture takes the line under it only when there is no heading.
      if (parts.heading) leaveLead(); else out.lead = lead;
      out.left.push(...body.filter((block) => block !== out.figure).map(leftBlock));
      break;
    case "media":
      out.lead = lead;
      out.figure = body.find(isFigure);
      out.blocks = body.filter((block) => block !== out.figure);
      break;
    case "quote":
      out.lead = lead;
      out.main = body.find((block) => block.kind === "quote");
      out.blocks = body.filter((block) => block !== out.main);
      break;
    case "compare": {
      out.sides = sidesOf(body);
      // Cut at sub-headings, both sides hold every block; cut in half, only the items are drawn.
      if (body[0]?.kind === "heading" && out.sides[1][0]?.kind === "heading") leaveLead();
      else leaveNonItems();
      break;
    }
    case "three":
    case "stat":
    case "timeline": {
      const all = itemsOf(body);
      out.items = all.slice(0, ITEM_PLACES[layout]);
      out.left.push(...all.slice(ITEM_PLACES[layout]).map((item) => leftText("item", item)).filter((l) => l.text));
      leaveNonItems();
      break;
    }
    case "codeMath":
      out.main = body.find((block) => block.kind === "code" || block.kind === "math") ?? body[0];
      out.blocks = body.filter((block) => block !== out.main);
      if (!out.main) out.lead = lead;
      break;
    case "bullets":
    case "text":
      out.lead = lead;
      out.blocks = body;
      break;
  }
  return out;
}

/** A layout that has a place for everything, to offer when this one leaves something off; null when this one does not,
 *  or no other would help. The page's own automatic layout first. */
export function layoutForAll(layout: LayoutId, page: { parts: PageParts; autoLayout: LayoutId }): LayoutId | null {
  const all = (id: LayoutId) => arrangeSlide(id, page.parts).left.length === 0;
  if (all(layout)) return null;
  return [page.autoLayout, "bullets" as const, "text" as const].find((id) => id !== layout && all(id)) ?? null;
}
