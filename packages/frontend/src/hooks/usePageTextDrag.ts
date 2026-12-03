import { useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { capturePointer, DRAG_SLOP_PX } from "../lib/pointerDrag";
import { isPrimaryPress } from "../lib/pageText";

// The pointer work of the 「劃線」 tool on a PDF page (components/pdf/PdfMarkLayer): a drag from where a passage starts to
// where it ends, in page units, with its direction kept (a passage runs in reading order from the press to the release).
// Which pointer may drag is the page's input policy, as for the 「引用」 frame (hooks/useInkRegionFrame): the pen and the
// mouse always do, a finger only when fingers draw (not "only scroll"); a second finger is a pinch that drops the drag.

type Point = { x: number; y: number };

export function usePageTextDrag({ rootRef, pageSize, stylusOnly, onDrag, onDone, onTap, onPenSeen }: {
  rootRef: RefObject<HTMLElement | null>;
  pageSize: { width: number; height: number };
  stylusOnly: boolean;
  /** While dragging: from the press to here. */
  onDrag: (from: Point, to: Point) => void;
  /** Let go after a drag. */
  onDone: (from: Point, to: Point) => void;
  /** Let go without a drag, at this point. */
  onTap: (at: Point) => void;
  onPenSeen?: () => void;
}) {
  // `tapOnly`: a finger while fingers only scroll — never captured, so a drag stays the browser's scroll; only a still press is a tap.
  const press = useRef<{ id: number; from: Point; moved: boolean; tapOnly: boolean } | null>(null);
  const touches = useRef(new Set<number>());
  const [dragging, setDragging] = useState(false);
  const fingerDrags = !stylusOnly;

  const toUnits = (e: { clientX: number; clientY: number }): Point => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { x: 0, y: 0 };
    return { x: ((e.clientX - rect.left) / rect.width) * pageSize.width, y: ((e.clientY - rect.top) / rect.height) * pageSize.height };
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    if (e.pointerType === "touch") {
      touches.current.add(e.pointerId);
      if (touches.current.size > 1) { press.current = null; setDragging(false); return; } // a second finger: pinch
      if (!fingerDrags) { // this finger scrolls; a press that stays still is still a tap
        press.current = { id: e.pointerId, from: toUnits(e), moved: false, tapOnly: true };
        return;
      }
    }
    if (!isPrimaryPress(e)) return;
    press.current = { id: e.pointerId, from: toUnits(e), moved: false, tapOnly: false };
    capturePointer(e.currentTarget, e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const at = toUnits(e);
    if (!p.moved) {
      const rect = rootRef.current?.getBoundingClientRect();
      const px = rect ? Math.hypot(((at.x - p.from.x) / pageSize.width) * rect.width, ((at.y - p.from.y) / pageSize.height) * rect.height) : 0;
      if (px < DRAG_SLOP_PX) return;
      if (p.tapOnly) { press.current = null; return; } // it is a scroll, not a tap
      p.moved = true;
      setDragging(true);
    }
    onDrag(p.from, at);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    setDragging(false);
    if (p.moved) onDone(p.from, toUnits(e));
    else onTap(toUnits(e));
  };
  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    if (press.current?.id === e.pointerId) { press.current = null; setDragging(false); }
  };
  return { handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }, dragging, fingerDrags };
}
