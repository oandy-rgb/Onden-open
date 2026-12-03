import { vibrate } from "../haptics";
import { HOLD_MS, HOLD_SLOP, holdSurface } from "../touchHold";

// A finger on a page layer while "fingers only scroll" (the 劃線 and 引用 tools over a PDF or handwriting page).
// One rule for every such layer, so a finger never has a dead spot:
//   still press, let go      = a tap (the same as a click with the pen or mouse);
//   moves past HOLD_SLOP     = the browser scrolls the page; this press is dropped;
//   still for HOLD_MS        = the layer takes this finger (`onHold`): it now drags a selection, and the page stops scrolling
//                              under it. The press then carries on in the layer's own pointer handlers.
// Same hold as the board's box select (lib/boardTouchGestures) and the note rows (lib/touchHold).
//
// Samsung Internet decides at `touchstart` whether a touch can be cancelled and ignores a later `touch-action`,
// so the layer's element needs `fingerSurface` (a non-passive touchstart) before the finger lands; the
// touchmove that stops the scroll is only cancelled once the hold has lasted, and never before.

/** Ref callback for the capture element of a layer that uses `createFingerPress`. */
export const fingerSurface = holdSurface;

type Down = { pointerId: number; clientX: number; clientY: number; currentTarget: EventTarget | null };
type Point = { clientX: number; clientY: number };

export interface FingerPressHandlers {
  /** The finger let go without moving or holding. */
  onTap: (e: Point) => void;
  /** The finger held still for HOLD_MS: take it (capture it, start the selection at `at`). */
  onHold: (target: EventTarget | null, pointerId: number, at: Point) => void;
}

export function createFingerPress(h: FingerPressHandlers) {
  let press: { id: number; x: number; y: number; target: EventTarget | null; held: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;

  const onTouchMove = (te: TouchEvent) => {
    // Before the hold a move is a scroll: let it. After the hold it is the selection: stop the scroll.
    if (press?.held && te.cancelable) te.preventDefault();
  };
  const end = () => {
    if (press?.timer != null) clearTimeout(press.timer);
    press = null;
    window.removeEventListener("touchmove", onTouchMove);
  };

  return {
    /** A finger landed (the layer calls this for `pointerType === "touch"` only). */
    down(e: Down) {
      end();
      window.addEventListener("touchmove", onTouchMove, { passive: false });
      const at = { clientX: e.clientX, clientY: e.clientY };
      const mine = { id: e.pointerId, x: e.clientX, y: e.clientY, target: e.currentTarget, held: false, timer: null as ReturnType<typeof setTimeout> | null };
      mine.timer = setTimeout(() => {
        mine.timer = null;
        if (press !== mine) return;
        mine.held = true;
        vibrate(10);
        h.onHold(mine.target, mine.id, at);
      }, HOLD_MS);
      press = mine;
    },
    /** The finger moved. Past the slop before the hold: it is a scroll, drop the press. */
    move(e: Point & { pointerId: number }) {
      if (!press || press.id !== e.pointerId || press.held) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) >= HOLD_SLOP) end();
    },
    /** The finger lifted. A press that never held is a tap; one that held goes on in the layer's handlers. */
    up(e: Point & { pointerId: number }) {
      if (!press || press.id !== e.pointerId) return;
      const tap = !press.held;
      end();
      if (tap) h.onTap(e);
    },
    /** The browser took the gesture (scroll, pinch) or a second finger landed. */
    cancel() { end(); },
    /** Whether a press is waiting to become a tap or a hold (not yet held). */
    get pending() { return press !== null && !press.held; },
  };
}
