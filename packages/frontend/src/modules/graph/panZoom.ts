// Moving around a picture: one finger or a mouse button drags, two fingers or the wheel zoom. Never smaller than the whole
// (zoom 1), and never past its edges, so what is laid out to fit stays in reach.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { capturePointer, DRAG_SLOP_PX } from "../../lib/pointerDrag";
import type { Area, Spot } from "./graphLayout";

/** Screen = picture × z + (x, y). */
export type View = { z: number; x: number; y: number };
export const WHOLE: View = { z: 1, x: 0, y: 0 };
const MAX_ZOOM = 6;
const DOUBLE_TAP_MS = 350;

function clampView({ z, x, y }: View, area: Area): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, z));
  const within = (v: number, length: number) => Math.min(0, Math.max(length * (1 - zoom), v));
  return { z: zoom, x: within(x, area.width), y: within(y, area.height) };
}

/** Zoom by `factor` keeping the picture under `from` and then moving it to `to`. */
export function zoomAt(view: View, factor: number, from: Spot, to: Spot, area: Area): View {
  const z = Math.min(MAX_ZOOM, Math.max(1, view.z * factor));
  const k = z / view.z;
  return clampView({ z, x: to.x - (from.x - view.x) * k, y: to.y - (from.y - view.y) * k }, area);
}

/** Something taken hold of in the picture: told where the finger is, and when it lets go. */
export type Hold = { move(to: Spot): void; release(): void };

/** `onGrab` is asked once a drag starts, for what was under the finger then (null: the drag moves the picture).
 *  `onTap` gets the tapped place in the picture, `twice` when it follows another tap there; `onHover` where the
 *  mouse rests (null when it leaves). `ref` goes on the element, so the wheel can be kept from scrolling the page. */
export function usePanZoom(
  area: Area, view: View, onView: (view: View) => void,
  onTap: (at: Spot, view: View, twice: boolean, mouse: boolean) => void,
  onHover: (at: Spot | null, zoom: number) => void,
  onGrab: (at: Spot, zoom: number, mouse: boolean) => Hold | null,
) {
  const [element, setElement] = useState<Element | null>(null);
  const pointers = useRef(new Map<number, Spot>());
  const [moved] = useState(() => ({ current: false }));
  const start = useRef<Spot>({ x: 0, y: 0 });
  const held = useRef<Hold | null>(null);
  const letGo = () => { held.current?.release(); held.current = null; };
  const lastTap = useRef<{ time: number; at: Spot }>({ time: -DOUBLE_TAP_MS, at: { x: 0, y: 0 } });
  const live = useRef(view);
  live.current = view;

  const local = (e: { clientX: number; clientY: number; currentTarget: EventTarget | null }): Spot => {
    const box = (e.currentTarget as Element).getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const inPicture = (at: Spot): Spot => ({ x: (at.x - live.current.x) / live.current.z, y: (at.y - live.current.y) / live.current.z });
  const set = (next: View) => { live.current = next; onView(next); };
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    e.preventDefault();
    const at = local(e);
    set(zoomAt(live.current, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), at, at, area));
  };
  useEffect(() => {
    if (!element) return;
    const listen = (e: Event) => wheel.current(e as WheelEvent);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, [element]);

  return {
    ref: setElement,
    onPointerLeave() { onHover(null, live.current.z); },
    onPointerDown(e: PointerEvent) {
      capturePointer(e.currentTarget, e.pointerId);
      // The middle button only drags.
      if (pointers.current.size === 0) {
        moved.current = e.button === 1;
        start.current = local(e);
      } else {
        moved.current = true;
        letGo();
      }
      pointers.current.set(e.pointerId, local(e));
    },
    onPointerMove(e: PointerEvent) {
      const before = pointers.current.get(e.pointerId);
      const now = local(e);
      if (!before) {
        if (e.pointerType === "mouse") onHover(inPicture(now), live.current.z);
        return;
      }
      const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
      pointers.current.set(e.pointerId, now);
      if (other) {
        const middle = (p: Spot) => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
        const apart = (p: Spot) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        set(zoomAt(live.current, apart(now) / apart(before), middle(before), middle(now), area));
        return;
      }
      if (!moved.current) {
        if (Math.hypot(now.x - start.current.x, now.y - start.current.y) <= DRAG_SLOP_PX) return;
        moved.current = true;
        held.current = onGrab(inPicture(start.current), live.current.z, e.pointerType === "mouse");
      }
      if (held.current) return held.current.move(inPicture(now));
      set(clampView({ ...live.current, x: live.current.x + now.x - before.x, y: live.current.y + now.y - before.y }, area));
    },
    onPointerUp(e: PointerEvent) {
      if (!pointers.current.delete(e.pointerId)) return;
      letGo();
      if (moved.current) return;
      const at = local(e);
      const twice = e.timeStamp - lastTap.current.time < DOUBLE_TAP_MS
        && Math.hypot(at.x - lastTap.current.at.x, at.y - lastTap.current.at.y) < 30;
      lastTap.current = { time: twice ? -DOUBLE_TAP_MS : e.timeStamp, at };
      onTap(inPicture(at), live.current, twice, e.pointerType === "mouse");
    },
    onPointerCancel(e: PointerEvent) {
      if (pointers.current.delete(e.pointerId)) letGo();
    },
  };
}
