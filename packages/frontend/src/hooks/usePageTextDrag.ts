import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { capturePointer, DRAG_SLOP_PX } from "../lib/pointerDrag";
import { isPrimaryPress } from "../lib/pageText";
import { createFingerPress } from "../lib/ink";

// The pointer work of the 「劃線」 tool on a PDF page (components/pdf/PdfMarkLayer): a drag from where a passage starts to
// where it ends, in page units, with its direction kept (a passage runs in reading order from the press to the release).
// Which pointer may drag is the page's input policy, as for the 「引用」 frame (hooks/useInkRegionFrame): the pen and the
// mouse always do, a finger only when fingers draw (not "only scroll"); a second finger is a pinch that drops the drag.
// A finger that only scrolls still taps, and holds still to pick text (lib/ink/fingerPress).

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
  const press = useRef<{ id: number; from: Point; moved: boolean } | null>(null);
  const touches = useRef(new Set<number>());
  const [dragging, setDragging] = useState(false);
  const fingerDrags = !stylusOnly;

  const toUnits = (e: { clientX: number; clientY: number }): Point => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { x: 0, y: 0 };
    return { x: ((e.clientX - rect.left) / rect.width) * pageSize.width, y: ((e.clientY - rect.top) / rect.height) * pageSize.height };
  };
  // A finger while fingers only scroll is never captured at first, so a drag stays the browser's scroll: a still press
  // is a tap, a held one becomes an ordinary press (and from then on picks text).
  const live = useRef({ onTap, toUnits });
  live.current = { onTap, toUnits };
  const finger = useRef<ReturnType<typeof createFingerPress> | null>(null);
  finger.current ??= createFingerPress({
    onTap: (at) => live.current.onTap(live.current.toUnits(at)),
    onHold: (target, id, at) => {
      press.current = { id, from: live.current.toUnits(at), moved: false };
      if (target instanceof Element) capturePointer(target, id);
    },
  });
  useEffect(() => () => finger.current?.cancel(), []);
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    if (e.pointerType === "touch") {
      touches.current.add(e.pointerId);
      if (touches.current.size > 1) { finger.current!.cancel(); press.current = null; setDragging(false); return; } // a second finger: pinch
      if (!fingerDrags) { if (isPrimaryPress(e)) finger.current!.down(e); return; } // this finger scrolls
    }
    if (!isPrimaryPress(e)) return;
    press.current = { id: e.pointerId, from: toUnits(e), moved: false };
    capturePointer(e.currentTarget, e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    finger.current!.move(e);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const at = toUnits(e);
    if (!p.moved) {
      const rect = rootRef.current?.getBoundingClientRect();
      const px = rect ? Math.hypot(((at.x - p.from.x) / pageSize.width) * rect.width, ((at.y - p.from.y) / pageSize.height) * rect.height) : 0;
      if (px < DRAG_SLOP_PX) return;
      p.moved = true;
      setDragging(true);
    }
    onDrag(p.from, at);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.up(e);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    setDragging(false);
    if (p.moved) onDone(p.from, toUnits(e));
    else onTap(toUnits(e));
  };
  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.cancel();
    if (press.current?.id === e.pointerId) { press.current = null; setDragging(false); }
  };
  return { handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }, dragging, fingerDrags };
}
