import { useLayoutEffect, type RefObject } from "react";
import { observeSize } from "../lib/observeSize";

/**
 * While the element in `ref` is stuck to the foot of the box that scrolls it (`position: sticky; bottom: 0`), that box
 * learns its height, so that what the browser scrolls into view (the caret of text being typed above a raised keyboard)
 * stops above the bar and not under it. A stuck bar is not something the browser leaves out of a scroll into view.
 * The height follows the bar (one row or two), as `--sticky-foot` on that box, which ViewTabs.css gives its `scroll-padding-bottom`;
 * where the bar is not sticky (a wider screen) nothing is set.
 */
export function useStickyFootClearance(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    let scroller: HTMLElement | null = null;
    const clear = () => { scroller?.style.removeProperty("--sticky-foot"); scroller = null; };
    const publish = () => {
      const view = bar.ownerDocument.defaultView;
      if (!view || view.getComputedStyle(bar).position !== "sticky") return clear();
      let box = bar.parentElement;
      while (box && !/(auto|scroll)/.test(view.getComputedStyle(box).overflowY)) box = box.parentElement;
      if (box !== scroller) clear();
      scroller = box;
      scroller?.style.setProperty("--sticky-foot", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    };
    publish();
    const stop = observeSize(bar, publish);
    return () => { stop(); clear(); };
  }, [ref]);
}
