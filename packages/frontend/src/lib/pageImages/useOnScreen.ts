import { useLayoutEffect, useState, type RefObject } from "react";
import { watchScrolls } from "../linkPreviewAttrs";
import { observeSize } from "../observeSize";
import { visiblePageRect, type Rect } from "./geometry";

/** The part of `element` on screen, in its own px: what is left after the window and every scrolling or clipping ancestor. */
function onScreen(element: HTMLElement): Rect | null {
  const box = element.getBoundingClientRect();
  if (!(box.width > 0) || !(element.clientWidth > 0)) return null;
  const root = element.ownerDocument.documentElement; // its client size is the window's, less scrollbars
  let left = Math.max(box.left, 0), top = Math.max(box.top, 0), right = Math.min(box.right, root.clientWidth), bottom = Math.min(box.bottom, root.clientHeight);
  for (let up = element.parentElement; up && up !== root; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = up.getBoundingClientRect();
    left = Math.max(left, clip.left); top = Math.max(top, clip.top);
    right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
  }
  return visiblePageRect({ left, top, right, bottom }, box, element.clientWidth);
}

/** What of `ref` is on screen, followed through scrolling and resizing while `active`; null when not asked or not measurable. */
export function useOnScreen(ref: RefObject<HTMLElement | null>, active: boolean): Rect | null {
  const [seen, setSeen] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    const measure = () => {
      const next = onScreen(element);
      setSeen((was) => (was && next && was.x === next.x && was.y === next.y && was.w === next.w && was.h === next.h ? was : next));
    };
    measure();
    const stops = [watchScrolls(measure), observeSize([element, element.ownerDocument.documentElement], measure)];
    return () => stops.forEach((stop) => stop());
  }, [ref, active]);
  return active ? seen : null;
}
