import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { KEYBOARD_PX as OPEN_THRESHOLD_PX } from "../lib/screenKeyboard";

/** The view as it was at the last resize, active hook or not: what a press into the editor measures its keyboard against
 *  (lib/screenKeyboard). `visible` is the visible height, `tallest` the tallest one seen at this width. */
let lastView = { width: 0, visible: 0, tallest: 0 };
export const viewAtPress = () => lastView;

/** Bottom edge, in layout px, of what the person can see: the window's bottom
 *  minus the on-screen keyboard. With visibleViewportTop, the one reader of
 *  `visualViewport` besides the hook below. */
export function visibleViewportBottom(): number {
  const vv = window.visualViewport;
  return vv ? vv.offsetTop + vv.height : window.innerHeight;
}

/** Marks a bar fixed on top of the on-screen keyboard (the editor's formatting row). */
export const KEYBOARD_BAR_ATTR = "data-keyboard-bar";

/** visibleViewportBottom, less any bar sitting on the keyboard (KEYBOARD_BAR_ATTR): how far down
 *  a floating surface may reach without going under that bar. */
export function visibleContentBottom(): number {
  let bottom = visibleViewportBottom();
  for (const bar of document.querySelectorAll(`[${KEYBOARD_BAR_ATTR}]`)) {
    const top = bar.getBoundingClientRect().top;
    if (top > 0 && top < bottom) bottom = top;
  }
  return bottom;
}

/** Top edge, in layout px, of what the person can see: 0 unless the browser has
 *  panned the page, as Chrome does to keep the caret above the keyboard. */
export function visibleViewportTop(): number {
  return window.visualViewport?.offsetTop ?? 0;
}

/** What the visible height was the last time the keyboard was up at this width (the last step, for a keyboard that rises in steps).
 *  The only memory of "how tall the keyboard is": it lets a surface that steps aside for a short screen start as the keyboard
 *  starts to rise, before any resize is measured. Null: not seen at this width, or the last guess from it did not come true. */
let openVisible: { width: number; height: number } | null = null;
/** The width `learn` last saw (the key of openVisible). */
let learnedWidth = 0;
/** The size (see VirtualKeyboard) `learn` last measured, active hook or not. */
let learnedSize = 0;

/** The visible height (layout px) with the keyboard up, as last seen at the current width; null if there is no record. */
export function rememberedOpenHeight(): number | null {
  return openVisible && openVisible.width === learnedWidth ? openVisible.height : null;
}

/** The hook's `size` as it is right now, also while no hook is active (an inactive hook reports 0 but keeps learning): what a
 *  surface that starts to wait for the keyboard compares later sizes with, so a screen already short without any keyboard
 *  (the browser's own bars back) does not count as a keyboard that rose. */
export function keyboardSizeNow(): number {
  return learnedSize;
}

/** A guess made from rememberedOpenHeight did not come true (no keyboard: a hardware one is attached): stop guessing until it is seen up again. */
export function forgetOpenKeyboard(): void {
  openVisible = null;
}

export type VirtualKeyboard = {
  /** The on-screen keyboard is up. Always false without visualViewport or
   *  with a hardware keyboard, so never require it to show something. */
  open: boolean;
  /** Layout px the keyboard hides at the bottom; a `position: fixed` bar at
   *  `bottom: inset` sits on top of it. 0 when the browser resizes the
   *  layout instead (the bar at bottom:0 is then already above it). */
  inset: number;
  /** Layout px the keyboard shrank the visible area by. Unlike `inset` it does not change when the browser only
   *  pans the visual viewport (offsetTop moves, size stays), as Android does while the person scrolls: key
   *  anything that must react to the keyboard, not to a pan, on this. */
  height: number;
  /** Layout px the keyboard takes of the tallest height seen at this width. Unlike `height` it also works when the browser
   *  resizes the layout (resizes-content: innerHeight shrinks with the keyboard, so `height` stays 0 there), and unlike `inset`
   *  it ignores pans. The one number that says "the keyboard grew or shrank": a keyboard with a tall top row rises in steps. */
  size: number;
};

/** What the view is now, once per resize or pan: `visible` height, the `width` it is measured at, the pinch-zoom `scale`.
 *  `layoutMoved`: the browser resized the layout, so the page itself takes its new place in this very frame. */
type ViewReading = { visible: number; width: number; scale: number; layoutMoved: boolean };

/** Sheets wait for the viewport resize and pan to settle together. */
export const SHEET_KEYBOARD_SETTLE_MS = 120;

/**
 * Follows the on-screen keyboard through `window.visualViewport` while
 * `active`. `open` compares the visible height with the tallest one seen at
 * this width (since the hook mounted, active or not), so it works whether the browser shrinks only the visual
 * viewport (Chrome, Safari) or the whole layout (resizes-content).
 *
 * `onView` hears every reading of the view (a callback, not state: the caller decides what a reading means).
 *
 * `settleMs`: report only once the viewport has been still that long. While
 * the keyboard rises Chrome also pans the page to bring the focused field into
 * view; a bottom sheet that follows every event moves against the pan and
 * bounces (measured on the owner's phone, 2026-10-30). Settled, it moves once.
 * A browser that resizes the layout instead (Android, resizes-content) has moved the page already: that is reported at
 * once, inside the same frame. Waiting there made a sheet take one height for the shorter window and another 120 ms later.
 */
export function useVirtualKeyboard(active: boolean, settleMs = 0, onView?: (view: ViewReading) => void): VirtualKeyboard {
  const [state, setState] = useState<VirtualKeyboard>({ open: false, inset: 0, height: 0, size: 0 });
  const baseline = useRef({ width: 0, height: 0 });
  const heard = useRef(onView);
  heard.current = onView;
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) { setState({ open: false, inset: 0, height: 0, size: 0 }); return; }
    // The tallest height is learned whether or not anyone is using the keyboard yet: a bar that appears while the
    // keyboard is already up (title tapped first, then the text) would otherwise take the shrunken height as the
    // full one and never see the keyboard close (Android, resizes-content).
    const learn = () => {
      const b = baseline.current;
      // Rotation or a split screen changes the width: start over.
      if (b.width !== window.innerWidth) { b.width = window.innerWidth; b.height = 0; }
      b.height = Math.max(b.height, window.innerHeight, vv.height);
      learnedWidth = b.width;
      learnedSize = Math.max(0, Math.round(b.height - vv.height));
      lastView = { width: b.width, visible: Math.round(vv.height), tallest: Math.round(b.height) };
    };
    if (!active) {
      learn();
      setState({ open: false, inset: 0, height: 0, size: 0 });
      vv.addEventListener("resize", learn);
      return () => vv.removeEventListener("resize", learn);
    }
    let layoutHeight: number | null = null; // as of the last update
    const update = () => {
      const before = layoutHeight;
      const layout = layoutHeight = window.innerHeight;
      const layoutMoved = before !== null && before !== layout;
      learn();
      const inset = Math.max(0, layout - vv.height - vv.offsetTop);
      const height = Math.max(0, layout - vv.height);
      const size = Math.max(0, Math.round(baseline.current.height - vv.height));
      const open = size > OPEN_THRESHOLD_PX;
      // A pinch-zoomed view is smaller too, with no keyboard at all: that height is not "the keyboard's" (what a guess is made from).
      const zoomed = (vv.scale ?? 1) > 1.01;
      if (open && !zoomed) openVisible = { width: baseline.current.width, height: Math.round(vv.height) };
      setState((prev) => (prev.open === open && prev.inset === inset && prev.height === height && prev.size === size ? prev : { open, inset, height, size }));
      heard.current?.({ visible: lastView.visible, width: baseline.current.width, scale: vv.scale ?? 1, layoutMoved });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = settleMs > 0 ? () => {
      clearTimeout(timer);
      if (window.innerHeight !== layoutHeight) flushSync(update);
      else timer = setTimeout(update, settleMs);
    } : update;
    update();
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    return () => { clearTimeout(timer); vv.removeEventListener("resize", schedule); vv.removeEventListener("scroll", schedule); };
  }, [active, settleMs]);
  return state;
}
