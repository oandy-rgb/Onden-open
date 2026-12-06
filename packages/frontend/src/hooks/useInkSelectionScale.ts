import { useCallback, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { scaleFrameFromCorner, type FrameCorner, type FrameMap, type InkRect } from "../lib/ink";
import { capturePointer } from "../lib/pointerDrag";

// Pulling a corner of the box around ink selected on the whiteboard: the box follows the pointer with its
// proportions kept (preview), and letting go scales the ink inside once — one undo step (engine.transformItems).
// The board has no page edge, so the box may grow in any direction.

const BOARD = { width: Infinity, height: Infinity };

export function useInkSelectionScale({ layerRef, viewportRef, boxOf, onScaled }: {
  layerRef: RefObject<HTMLElement | null>;
  viewportRef: RefObject<{ x: number; y: number; zoom: number }>;
  /** The box around the selected ink now (document units), or null when nothing is selected. */
  boxOf: () => InkRect | null;
  /** The pointer was released: scale the ink so what was in `map.from` is in `map.to`. */
  onScaled: (map: FrameMap) => void;
}) {
  const [preview, setPreview] = useState<InkRect | null>(null);

  const start = useCallback((corner: FrameCorner) => (e: ReactPointerEvent<HTMLElement>) => {
    const from = boxOf();
    if (!from || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation(); // the box underneath would start a move
    const el = e.currentTarget;
    capturePointer(el, e.pointerId);
    const toDoc = (ev: { clientX: number; clientY: number }) => {
      const layer = layerRef.current?.getBoundingClientRect(), vp = viewportRef.current;
      return { x: (ev.clientX - (layer?.left ?? 0) - vp.x) / vp.zoom, y: (ev.clientY - (layer?.top ?? 0) - vp.y) / vp.zoom };
    };
    let latest = from;
    const move = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) { latest = scaleFrameFromCorner(from, corner, toDoc(ev), BOARD); setPreview(latest); } };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      setPreview(null);
      if (ev.type === "pointerup" && latest !== from) onScaled({ from, to: latest });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }, [layerRef, viewportRef, boxOf, onScaled]);

  return { preview, start };
}
