import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { currentDragTag, subscribeDragTag } from "../../lib/dragTag";
import { TopLayerPortal } from "./TopLayerPortal";
import { layerClass } from "./layer";
import "./ui.css";

// The small card that rides next to the pointer while a task is carried to a calendar
// (「讀第 8 章 · 12/10 14:00」), so where it would land is read before it is let go. What it
// says is lib/dragTag's (set by lib/taskDrag) (whoever is dragging sets it and clears it when the drag ends); this
// only draws it, pinned to the window. It never takes the pointer (a drop must reach what is under it).

/** The card's least distance from the window's sides, in px. */
const EDGE = 8;

/** Mounted once by a screen that takes dropped tasks: draws the card while one is carried. */
export function DragTag() {
  const tag = useSyncExternalStore(subscribeDragTag, currentDragTag, () => null);
  const ref = useRef<HTMLDivElement>(null);
  // Centred over the pointer, but kept inside the window (a finger at a phone's edge would push it off).
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tag) return;
    // The layer it is drawn in spans the window: its box is the room.
    const box = el.parentElement?.getBoundingClientRect();
    if (!box) return;
    const half = el.offsetWidth / 2;
    setShift(Math.min(Math.max(tag.x, box.left + EDGE + half), Math.max(box.left + EDGE + half, box.right - EDGE - half)) - tag.x);
  }, [tag]);
  if (!tag) return null;
  return (
    <TopLayerPortal>
      <div ref={ref} className={`${layerClass.fixed} ui-drag-tag`} data-testid="drag-tag" aria-hidden="true" style={{ "--x": `${tag.x + shift}px`, "--y": `${tag.y}px` } as CSSProperties}>{tag.text}</div>
    </TopLayerPortal>
  );
}
