import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { InkRegion } from "@onden/markdown/ink";
import { moveRegion, regionFromDrag, resizeRegion, type RegionCorner } from "../lib/inkRegionQuote";
import { capturePointer, DRAG_SLOP_PX } from "../lib/pointerDrag";
import { isPrimaryPress } from "../lib/pageText";
import { createFingerPress, moveFrame, scaleFrameFromCorner, type InkRect, type SelectionGhost } from "../lib/ink";
import { onDocument } from "../lib/globalEvents";

// The pointer work of the 「引用」 frame (components/page/InkRegionLayer): drag out a frame, pull a corner,
// move it. Which pointer may frame is the page's input policy: the pen and the mouse always do, a finger
// only when fingers draw (not "only scroll"), and a second finger is a pinch that drops the frame.
// A finger that only scrolls still taps, and holds still to drag out a frame (lib/ink/fingerPress).
//
// With `onCarry` the frame is a selection (hooks/usePageClipboard): pulling a corner keeps the proportions, and a finger
// on it moves or resizes it even when fingers only scroll. While the pointer is down only the frame and the lifted
// picture of the selection follow (`onLift`, `dragging`); letting go reports (old frame, new frame) once, so the
// selected things go there as one step. A press that is cancelled (the system took the pointer, a second finger
// landed, the selection was put away) changes nothing.

/** `down`: where it was pressed (client px); `going`: it has gone far enough to be a drag. */
type Held = { id: number; pointer: string; down: { x: number; y: number }; going: boolean; start: InkRegion; latest: InkRegion; lifted?: SelectionGhost | null };
type Press =
  | { kind: "draw"; id: number; from: { x: number; y: number }; moved: boolean }
  | (Held & { kind: "move"; last: { x: number; y: number } })
  /** `grab`: from the corner to where it was taken hold of, so taking hold does not resize. */
  | (Held & { kind: "resize"; corner: RegionCorner; grab: { x: number; y: number } });

const rectOf = (r: InkRegion): InkRect => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h });
const regionOf = (page: string, r: InkRect): InkRegion => ({ page, x: Math.round(r.x1), y: Math.round(r.y1), w: Math.round(r.x2 - r.x1), h: Math.round(r.y2 - r.y1) });

export function useInkRegionFrame({ pageKey, pageSize, rootRef, stylusOnly, region, onRegionChange, onPenSeen, onCarry, onLift }: {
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
  /** A move or resize of a selection starts: its picture, to follow the drag. `sheet` is the page's element. */
  onLift?: (sheet: HTMLElement) => SelectionGhost | null;
}) {
  const press = useRef<Press | null>(null);
  const touches = useRef(new Set<number>());
  const [draft, setDraft] = useState<InkRegion | null>(null);
  /** Where a selection's frame is while it is being dragged. */
  const [dragging, setDragging] = useState<InkRegion | null>(null);
  const mine = region;
  const unwatch = useRef<(() => void) | null>(null);

  /** The selection drag is over, however it ended: the page is as it was. */
  const letGo = useCallback(() => {
    const p = press.current;
    if (p && p.kind !== "draw") p.lifted?.drop();
    press.current = null;
    unwatch.current?.();
    unwatch.current = null;
    setDragging(null);
  }, []);
  useEffect(() => () => letGo(), [letGo]);
  useEffect(() => { if (!mine && press.current && press.current.kind !== "draw") letGo(); }, [mine, letGo]);

  const toUnits = useCallback((e: { clientX: number; clientY: number }) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { x: 0, y: 0 };
    return { x: ((e.clientX - rect.left) / rect.width) * pageSize.width, y: ((e.clientY - rect.top) / rect.height) * pageSize.height };
  }, [rootRef, pageSize.width, pageSize.height]);

  const fingerFrames = !stylusOnly;
  /** A selection or the quote frame is being moved or resized. */
  const carrying = () => press.current !== null && press.current.kind !== "draw";
  const live = useRef({ toUnits, pageKey, onRegionChange });
  live.current = { toUnits, pageKey, onRegionChange };
  const finger = useRef<ReturnType<typeof createFingerPress> | null>(null);
  finger.current ??= createFingerPress({
    onTap: () => live.current.onRegionChange(null), // a tap puts the old frame away, as for the pen
    onHold: (target, id, at) => {
      if (carrying()) return;
      press.current = { kind: "draw", id, from: live.current.toUnits(at), moved: false };
      if (target instanceof Element) capturePointer(target, id);
    },
  });
  useEffect(() => () => finger.current?.cancel(), []);
  const onCaptureDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    if (e.pointerType === "touch") touches.current.add(e.pointerId);
    // One drag at a time: while a selection is carried, a palm or the pen on the paper changes nothing (taking
    // `press` would lose the drag and leave its lifted picture behind). A second finger on a finger's drag is a pinch.
    const held = press.current;
    if (held && held.kind !== "draw" && !(held.pointer === "touch" && e.pointerType === "touch")) return;
    if (e.pointerType === "touch") {
      if (touches.current.size > 1) { finger.current!.cancel(); letGo(); setDraft(null); return; } // a second finger: pinch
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
    } else if (mine) {
      // A tap on a selection, with the hand's small shake, moves nothing.
      if (onCarry && !p.going && Math.hypot(e.clientX - p.down.x, e.clientY - p.down.y) < DRAG_SLOP_PX) return;
      p.going = true;
      let next: InkRegion;
      if (p.kind === "move") {
        next = onCarry ? regionOf(pageKey, moveFrame(rectOf(p.latest), at.x - p.last.x, at.y - p.last.y, pageSize)) : moveRegion(p.latest, at.x - p.last.x, at.y - p.last.y, pageSize);
        p.last = at;
      } else {
        const to = { x: at.x - p.grab.x, y: at.y - p.grab.y };
        // A selection keeps its proportions (the content scales evenly); the quote frame is free.
        next = onCarry ? regionOf(pageKey, scaleFrameFromCorner(rectOf(p.start), p.corner, to, pageSize)) : resizeRegion(mine, p.corner, at, pageSize);
      }
      p.latest = next;
      if (!onCarry) { onRegionChange(next); return; }
      if (p.lifted === undefined) {
        const sheet = rootRef.current?.closest<HTMLElement>("[data-page-key]");
        p.lifted = sheet ? onLift?.(sheet) ?? null : null;
      }
      p.lifted?.follow({ from: rectOf(p.start), to: rectOf(next) });
      setDragging(next);
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.up(e);
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (p.kind !== "draw") {
      const { start, latest } = p;
      letGo();
      if (onCarry && (start.x !== latest.x || start.y !== latest.y || start.w !== latest.w || start.h !== latest.h)) onCarry(start, latest);
      return;
    }
    press.current = null;
    setDraft(null);
    // A tap, or a frame too small to be meant, puts the old frame away: pressing elsewhere cancels.
    onRegionChange(p.moved ? regionFromDrag(pageKey, p.from, toUnits(e), pageSize) : null);
  };
  const onCancel = (e: ReactPointerEvent<HTMLElement>) => {
    touches.current.delete(e.pointerId);
    finger.current!.cancel();
    const p = press.current;
    if (p?.id === e.pointerId) {
      letGo(); // a selection that was being dragged is where it was
      setDraft(null);
    }
  };
  const startOn = (kind: "move" | "resize", corner?: RegionCorner) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "pen") onPenSeen?.();
    // "Only scroll" for fingers: a finger on the quote frame scrolls and pinches the page. A selection was already
    // pointed at, so a finger on it drags it.
    if (e.pointerType === "touch" && !fingerFrames && !onCarry) return;
    // A palm put down while the pen (or a finger) holds the frame changes nothing.
    if (!isPrimaryPress(e) || !mine || (press.current && press.current.kind !== "draw")) return;
    e.stopPropagation();
    e.preventDefault(); // no native drag of the selected page text from under the frame or its corner (it cancels the pointer)
    const at = toUnits(e), held = { id: e.pointerId, pointer: e.pointerType, down: { x: e.clientX, y: e.clientY }, going: false, start: mine, latest: mine };
    press.current = kind === "move" ? { ...held, kind, last: at } : {
      ...held, kind, corner: corner!,
      grab: onCarry ? { x: at.x - (corner!.endsWith("w") ? mine.x : mine.x + mine.w), y: at.y - (corner!.startsWith("n") ? mine.y : mine.y + mine.h) } : { x: 0, y: 0 },
    };
    // Another finger anywhere is a pinch, not part of this drag.
    if (onCarry && e.pointerType === "touch") {
      const id = e.pointerId;
      unwatch.current = onDocument("pointerdown", (other) => { if (other.pointerType === "touch" && other.pointerId !== id) letGo(); }, { capture: true });
    }
    capturePointer(e.currentTarget, e.pointerId);
  };
  // Handles and the frame body keep the pointer they captured: route their events through the same handlers.
  const forward = { onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onCancel };
  return { draft, dragging, onCaptureDown, startOn, forward, fingerFrames };
}
