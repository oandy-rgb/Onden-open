// A task carried to a place that plans it: a day's column or an hour of the time grid, a day of
// the month. One way to carry it, for every source (the 待辦 rows, the 「這天要做」 list):
//   - mouse: the browser's own drag (`draggable`), the task's id in the drag data;
//   - finger and pen: hold, then drag (lib/pointerDragSession, the shared hold gesture) — the
//     browser's drag does not work under a finger.
// A place that takes tasks is a drop zone (`taskDropZone`): it says what the task would become
// at a point (「12/10 14:00」 or 「12/10」), which rides beside the pointer (ui DragTag), and
// takes the drop. Both ways of carrying reach the same zone, so they cannot disagree.

import { setDragTag as setTag } from "./dragTag";
import { registerModuleState } from "./moduleState";
import { closestAtPoint, trackPointerDrag } from "./pointerDragSession";

export const TASK_DRAG_TYPE = "text/x-onden-task";

/** Whether a drag in progress carries a task (readable while dragging; the id is not). */
const dragCarriesTask = (event: React.DragEvent): boolean => Array.from(event.dataTransfer.types ?? []).includes(TASK_DRAG_TYPE);

/** The id of the task dropped, or "". */
const droppedTaskId = (event: React.DragEvent): string => event.dataTransfer.getData(TASK_DRAG_TYPE);

// ── The card beside the pointer: lib/dragTag (kept apart so the ui DragTag does not load the drag code) ──

const dragTagText = (title: string, where: string | null) => (where ? `${title} · ${where}` : title);

// ── Drop zones ──────────────────────────────────────────────────────────────

export type TaskDropZone = {
  /** A task is over the zone at a viewport point (`at`: the element under it): where it would land, in
   *  words, or null when it cannot land there. */
  over: (x: number, y: number, at: Element | null) => string | null;
  /** The task left the zone (or the drag ended). */
  leave: () => void;
  /** The task was let go at a viewport point. */
  drop: (id: string, x: number, y: number, at: Element | null) => void;
};

const ZONE_ATTR = "data-task-drop";
const zones = new Map<Element, TaskDropZone>();

/** Ref callback maker: the element becomes a drop zone for tasks carried by a finger (the mouse's
 *  drag reaches it through `taskDropHandlers`). Re-registers with the latest zone on every render. */
export function registerTaskDropZone(el: Element | null, zone: TaskDropZone): () => void {
  if (!el) return () => {};
  el.setAttribute(ZONE_ATTR, "");
  zones.set(el, zone);
  return () => { if (zones.get(el) === zone) zones.delete(el); };
}

const zoneAt = (x: number, y: number): TaskDropZone | null => {
  const el = closestAtPoint(x, y, `[${ZONE_ATTR}]`);
  return el ? zones.get(el) ?? null : null;
};
const elementAt = (x: number, y: number): Element | null => document.elementFromPoint?.(x, y) ?? null;

// The title of the task the mouse is dragging (the drag data cannot be read until the drop).
let mouseTitle = "";

/** The mouse's drag over a zone: the same `over` / `drop` a finger reaches. */
export function taskDropHandlers(zone: TaskDropZone) {
  return {
    onDragOver: (event: React.DragEvent) => {
      if (!dragCarriesTask(event)) return;
      event.preventDefault();
      setTag({ text: dragTagText(mouseTitle, zone.over(event.clientX, event.clientY, event.target as Element)), x: event.clientX, y: event.clientY });
    },
    onDragLeave: (event: React.DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      zone.leave();
      setTag(null);
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      zone.leave();
      setTag(null);
      const id = droppedTaskId(event);
      if (id) zone.drop(id, event.clientX, event.clientY, event.target as Element);
    },
  };
}

// ── Sources ─────────────────────────────────────────────────────────────────

// The last press was a finger or a pen: the browser's own drag that may follow belongs to the hold.
let touching = false;

// What a drag in progress leaves behind (the card, the title, the zones on screen): this page's screen state.
registerModuleState({ name: "taskDrag", scope: "ui", clear: () => { mouseTitle = ""; touching = false; zones.clear(); } });

/** Props that make an element carry the task: the mouse drags it, a finger holds then drags it.
 *  `onLift` / `onSettle`: the hold lifted it / the carry ended (to draw it lifted meanwhile). */
export function taskDragSource(id: string, title = "", { onLift, onSettle }: { onLift?: () => void; onSettle?: () => void } = {}) {
  return {
    draggable: true,
    onPointerDown: (event: React.PointerEvent) => {
      touching = event.pointerType !== "mouse";
      if (!touching) return;
      let zone: TaskDropZone | null = null;
      const end = () => { zone?.leave(); zone = null; setTag(null); onSettle?.(); };
      trackPointerDrag(event, {
        hold: true,
        onLift: () => { onLift?.(); },
        onDrag: (x, y) => {
          const next = zoneAt(x, y);
          if (next !== zone) zone?.leave();
          zone = next;
          setTag({ text: dragTagText(title, zone?.over(x, y, elementAt(x, y)) ?? null), x, y });
        },
        onEnd: (x, y, dragged) => {
          const target = dragged ? zoneAt(x, y) : null;
          end();
          if (target) target.drop(id, x, y, elementAt(x, y));
        },
        onCancel: end,
      });
    },
    onDragStart: (event: React.DragEvent) => {
      // A finger's press already belongs to the hold gesture: the browser's drag would be a second one.
      if (touching) { event.preventDefault(); return; }
      mouseTitle = title;
      event.dataTransfer.setData(TASK_DRAG_TYPE, id);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => { setTag(null); },
  };
}
