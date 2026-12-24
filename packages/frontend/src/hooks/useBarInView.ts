import { useEffect, useState } from "react";
import type { RefObject } from "react";
import type { InkRegion } from "@onden/markdown/ink";
import { observeSize } from "../lib/observeSize";

// The bar of a selection's frame stays where it can be pressed: under the frame, above it when there is no room
// under, inside the frame's lower edge when there is neither, and never past the side of what is on screen (a
// page zoomed to 200% on a phone shows only part of its width). It moves as the pages scroll and zoom.

const GAP = 6;
const EDGE = 4;
/** The page's zoom button lies over the bottom of the view. */
const BOTTOM_CLEAR = 56;

/** A ref for the bar; `region` null: nothing to place. The frame is worked out from the region, not measured: its
 *  element may still be on its way there (a transition). */
export function useBarInView(layerRef: RefObject<HTMLElement | null>, region: InkRegion | null, pageSize: { width: number; height: number }): (bar: HTMLDivElement | null) => void {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const { width: pageWidth, height: pageHeight } = pageSize;
  useEffect(() => {
    const layer = layerRef.current;
    const scroller = layer?.closest<HTMLElement>(".pagebook-scroll");
    if (!region || !bar || !layer || !scroller) return;
    const place = () => {
      const view = scroller.getBoundingClientRect(), page = layer.getBoundingClientRect();
      if (view.width === 0 || page.width === 0) return;
      const frame = {
        left: page.left + (region.x / pageWidth) * page.width,
        top: page.top + (region.y / pageHeight) * page.height,
        bottom: page.top + ((region.y + region.h) / pageHeight) * page.height,
      };
      const width = bar.offsetWidth, height = bar.offsetHeight;
      const left = Math.max(Math.max(view.left, page.left) + EDGE, Math.min(frame.left, Math.min(view.right, page.right) - width - EDGE));
      const under = frame.bottom + GAP, over = frame.top - GAP - height, last = view.bottom - BOTTOM_CLEAR - height;
      const top = under <= last ? Math.max(under, view.top + EDGE) : over >= view.top + EDGE ? Math.min(over, last) : Math.max(view.top + EDGE, last);
      bar.style.setProperty("--bx", `${left - page.left}px`);
      bar.style.setProperty("--by", `${top - page.top}px`);
      bar.classList.add("ink-region-bar--placed");
    };
    place();
    scroller.addEventListener("scroll", place, { passive: true });
    const stops = [observeSize(layer, place), observeSize(scroller, place)];
    return () => { scroller.removeEventListener("scroll", place); for (const stop of stops) stop(); };
  }, [layerRef, bar, region?.x, region?.y, region?.w, region?.h, pageWidth, pageHeight]); // eslint-disable-line react-hooks/exhaustive-deps -- the region's numbers, not the object made each render

  return setBar;
}
