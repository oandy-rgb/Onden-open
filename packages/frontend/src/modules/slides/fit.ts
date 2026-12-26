// 「有沒有放完」, answered in one place for the screen, the speaker notes and the PPTX. Two ways content does not make
// it: the layout has no place for it (arrangeSlide, known before drawing), or its place runs past the slide (only the
// drawn canvas knows).

import { DECK_CANVAS } from "@onden/site/look";
import { arrangeSlide, type LeftOff } from "./arrange";
import { isLayoutId, type PageParts } from "./pages";

export type NotShown = {
  /** Something drawn runs past its place and is cut off. */
  overflow: boolean;
  /** What the layout does not draw at all. */
  left: LeftOff[];
};

/** Rounding, and a border on the area's edge. */
const SLACK_PX = 1.5;

export const overflowsWide = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;

/** A box of its own: inline words are measured by the block that holds them; a formula and a drawing as a whole. */
function isBox(el: Element): boolean {
  if (el.parentElement?.closest(".katex, svg")) return false;
  const display = getComputedStyle(el).display;
  return display !== "inline" && display !== "contents" && display !== "none" && el.getAttribute("aria-hidden") !== "true";
}

/** True when a box sits outside the area that clips it. By where the boxes are, not scrollHeight: that counts the last
 *  block's margin (a warning with everything visible) and misses what centred content pushes out of the top. The left
 *  edge is not looked at: a task line's box hangs into its list's own indent. */
function isCut(canvas: HTMLElement): boolean {
  const slack = SLACK_PX * (canvas.getBoundingClientRect().width / DECK_CANVAS.width || 1);
  const past = [canvas, ...canvas.querySelectorAll<HTMLElement>(".sv-fit")].some((area) => {
    const room = area.getBoundingClientRect();
    return [...area.querySelectorAll("*")].some((el) => {
      if (!isBox(el)) return false;
      const box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) return false;
      return box.bottom > room.bottom + slack || box.top < room.top - slack || box.right > room.right + slack;
    });
  });
  if (past) return true;
  // Words that run out of their own box sideways (a long line of code, a number that never wraps).
  if ([canvas, ...canvas.querySelectorAll<HTMLElement>(".sv-fit, pre, pre > code, .katex-display")].some(overflowsWide)) return true;
  return [...canvas.querySelectorAll("pre")].some((pre) => pre.scrollHeight > pre.clientHeight + 1);
}

/** What did not make it onto this slide, asked of its drawn canvas. */
export function notShown(canvas: HTMLElement, parts: PageParts): NotShown {
  const layout = canvas.dataset.layout ?? "";
  return { overflow: isCut(canvas), left: isLayoutId(layout) ? arrangeSlide(layout, parts).left : [] };
}
