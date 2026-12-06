import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { InkRegion } from "@onden/markdown/ink";
import { moveRegion, regionFromDrag, resizeRegion, type RegionCorner } from "../lib/inkRegionQuote";
import { capturePointer, DRAG_SLOP_PX } from "../lib/pointerDrag";
import { isPrimaryPress } from "../lib/pageText";
import { createFingerPress, moveFrame, scaleFrameFromCorner, type InkRect } from "../lib/ink";

// The pointer work of the 「引用」 frame (components/page/InkRegionLayer): drag out a frame, pull a corner,
// move it. Which pointer may frame is the page's input policy: the pen and the mouse always do, a finger
// only when fingers draw (not "only scroll"), and a second finger is a pinch that drops the frame.
// A finger that only scrolls still taps, and holds still to drag out a frame (lib/ink/fingerPress).
//
// With `onCarry` the frame is a selection: pulling a corner keeps the proportions, and letting go after a move or a
// resize reports (old frame, new frame) once, so what is inside goes with it as one step (hooks/usePageClipboard).
// While the pointer is down only the frame follows; a cancelled press (the system took the pointer) puts it back.

type Press =
  | { kind: "draw"; id: number; from: { x: number; y: number }; moved: boolean }
  | { kind: "move"; id: number; last: { x: number; y: number }; start: InkRegion; latest: InkRegion }
  | { kind: "resize"; id: number; corner: RegionCorner; start: InkRegion; latest: InkRegion };

const rectOf = (r: InkRegion): InkRect => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h });
const regionOf = (page: string, r: InkRect): InkRegion => ({ page, x: Math.round(r.x1), y: Math.round(r.y1), w: Math.round(r.x2 - r.x1), h: Math.round(r.y2 - r.y1) });

export function useInkRegionFrame({ pageKey, pageSize, rootRef, stylusOnly, region, onRegionChange, onPenSeen, onCarry }: {
  pageKey: string;
  pageSize: { width: number; height: number };
  rootRef: RefObject<HTMLElement | null>;
  stylusOnly: boolean;
  /** This page's frame, if it has one. */
  region: InkRegion | null;
  onRegionChange: (region: InkRegion | null) => void;
  /** The pen touched the screen (the page learns this is a pen device). */
  onPenSeen?: () => void;
  /** A finished move or resize of the frame: what was in `from` goes to `to` (proportions kept). */
  onCarry?: (from: InkRegion, to: InkRegion) => void;
}) {
  const press = useRef<Press | null>(null);
  const touches = useRef(new Set<number>());
  const [draft, setDraft] = useState<InkRegion | null>(null);
  const mine = region;

  const toUnits = useCallback((e: { clientX: number; clientY: number }) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { x: 0, y: 0 };
    return { x: ((e.clientX - rect.left) / rect.width) * pageSize.width, y: ((e.clientY - rect.top) / rect.height) * pageSize.height };
  }, [rootRef, pageSize.width, pageSize.height]);

  const fingerFrames = !stylusOnly;
  const live = useRef({ toUnits, pageKey, onRegionChange });
  live.current = { toUnits, pageKey, onRegionChange };
  const finger = useRef<ReturnType<typeof createFingerPress> | null>(null);
  finger.current ??= createFingerPress({
    onTap: () => live.current.onRegionChange(null), // a tap puts the old frame away, as for the pen
    onHold: (target, id, at) => {
      press.current = { kind: "draw", id, from: live.current.toUnits(at), moved: false };
      if (target instanceof Element) capturePointer(target, id);
    },
  });
  useEffect(() => () => finger.current?.cancel(), []);
  const onCaptureDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    if (e.pointerType === "touch") {
      touches.current.add(e.pointerId);
      if (touches.current.size > 1) { finger.current!.cancel(); press.current = null; setDraft(null); return; } // a second finger: pinch
      if (!fingerFrames) { if (isPrimaryPress(e)) finger.current!.down(e); return; } // this finger scrolls
    }
    if (!isPrimaryPress(e)) return;
    press.current = { kind: "draw", id: e.pointerId, from: toUnits(e), moved: false };
    capturePointer(e.currentTarget, e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    finger.current!.move(e);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const at = toUnits(e);
    if (p.kind === "draw") {
      const rect = rootRef.current?.getBoundingClientRect();
      const px = rect ? Math.hypot(((at.x - p.from.x) / pageSize.width) * rect.width, ((at.y - p.from.y) / pageSize.height) * rect.height) : 0;
      if (!p.moved && px < DRAG_SLOP_PX) return;
      p.moved = true;
      // While dragging the frame follows the pointer even below the smallest size; letting go decides.
      setDraft({ page: pageKey, x: Math.max(0, Math.min(p.from.x, at.x)), y: Math.max(0, Math.min(p.from.y, at.y)), w: Math.min(pageSize.width, Math.abs(at.x - p.from.x)), h: Math.min(pageSize.height, Math.abs(at.y - p.from.y)) });
    } else if (p.kind === "move" && mine) {
      const next = onCarry ? regionOf(pageKey, moveFrame(rectOf(mine), at.x - p.last.x, at.y - p.last.y, pageSize)) : moveRegion(mine, at.x - p.last.x, at.y - p.last.y, pageSize);
      p.latest = next;
      onRegionChange(next);
      p.last = at;
    } else if (p.kind === "resize" && mine) {
      // A selection keeps its proportions (the content scales evenly); the quote frame is free.
      const next = onCarry ? regionOf(pageKey, scaleFrameFromCorner(rectOf(p.start), p.corner, at, pageSize)) : resizeRegion(mine, p.corner, at, pageSize);
      p.latest = next;
      onRegionChange(next);
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.up(e);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (p.kind !== "draw") {
      const { start, latest } = p;
      if (onCarry && (start.x !== latest.x || start.y !== latest.y || start.w !== latest.w || start.h !== latest.h)) onCarry(start, latest);
      return;
    }
    setDraft(null);
    // A tap, or a frame too small to be meant, puts the old frame away: pressing elsewhere cancels.
    onRegionChange(p.moved ? regionFromDrag(pageKey, p.from, toUnits(e), pageSize) : null);
  };
  const onCancel = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.cancel();
    const p = press.current;
    if (p?.id === e.pointerId) {
      press.current = null;
      setDraft(null);
      if (p.kind !== "draw" && onCarry) onRegionChange(p.start); // the pointer was taken away: nothing moved
    }
  };
  const startOn = (kind: "move" | "resize", corner?: RegionCorner) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    // "Only scroll" for fingers: a finger on the frame scrolls and pinches the page, it does not move or resize it.
    if (e.pointerType === "touch" && !fingerFrames) return;
    if (!isPrimaryPress(e) || !mine) return;
    e.stopPropagation();
    e.preventDefault(); // no native drag of the selected page text from under the frame or its corner (it cancels the pointer)
    press.current = kind === "move" ? { kind, id: e.pointerId, last: toUnits(e), start: mine, latest: mine } : { kind, id: e.pointerId, corner: corner!, start: mine, latest: mine };
    capturePointer(e.currentTarget, e.pointerId);
  };
  // Handles and the frame body keep the pointer they captured: route their events through the same handlers.
  const forward = { onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onCancel };
  return { draft, onCaptureDown, startOn, forward, fingerFrames };
}
