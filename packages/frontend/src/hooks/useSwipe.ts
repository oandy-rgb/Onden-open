// A horizontal swipe on a surface that pages (the calendar's week, month and day): touch handlers to spread on
// it. It stays out of the way of what else a finger does there — see the conditions below.

import { useRef, type TouchEvent } from "react";
import { swipeIntent, type TouchPoint } from "../lib/swipe";
import { HOLD_MS, HOLD_SLOP } from "../lib/touchHold";

/** A touch starting this close to a side of the surface is left alone: at the screen's edge it is the system's back gesture. */
const EDGE_PX = 24;

/** A box overflowing by less than this is a rounding of its borders, not something a finger scrolls. */
const SCROLL_SLACK_PX = 8;

/** Whether something between `from` and `surface` scrolls sideways: the finger is moving that. */
function scrollsSideways(from: Element, surface: Element): boolean {
  for (let el: Element | null = from; el && el !== surface; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + SCROLL_SLACK_PX && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

export function useSwipe(onSwipe: (direction: -1 | 1) => void) {
  // `moved`: it left its spot. A finger still for HOLD_MS is holding (lifting a row, drawing a slot), not swiping.
  const touch = useRef<(TouchPoint & { moved: boolean }) | null>(null);
  return {
    onTouchStart(e: TouchEvent) {
      const first = e.touches[0];
      const target = e.target as Element;
      const box = e.currentTarget.getBoundingClientRect();
      const taken = !first || e.touches.length > 1
        || first.clientX < box.left + EDGE_PX || first.clientX > box.right - EDGE_PX
        // A dialog opened from the surface is not the surface (its events still bubble here).
        || target.closest("dialog") !== e.currentTarget.closest("dialog") || scrollsSideways(target, e.currentTarget);
      touch.current = taken ? null : { x: first.clientX, y: first.clientY, t: e.timeStamp, moved: false };
    },
    onTouchMove(e: TouchEvent) {
      const start = touch.current;
      const now = e.touches[0];
      if (!start || !now || start.moved) return;
      if (Math.hypot(now.clientX - start.x, now.clientY - start.y) < HOLD_SLOP) return;
      if (e.timeStamp - start.t >= HOLD_MS) touch.current = null;
      else start.moved = true;
    },
    onTouchEnd(e: TouchEvent) {
      const start = touch.current;
      const end = e.changedTouches[0];
      touch.current = null;
      if (!start || !end) return;
      const intent = swipeIntent(start, { x: end.clientX, y: end.clientY, t: e.timeStamp });
      if (intent) onSwipe(intent === "next" ? 1 : -1);
    },
    onTouchCancel() { touch.current = null; },
  };
}
