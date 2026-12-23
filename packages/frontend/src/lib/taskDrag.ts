// A task carried to a place that plans it: a day's column or an hour of the time grid, a day of
// the month. One way to carry it, for every source (the 待辦 rows, the 「這天要做」 list):
//   - mouse: the browser's own drag (`draggable`), the task's id in the drag data;
//   - finger and pen: hold, then drag (lib/pointerDragSession, the shared hold gesture) — the
//     browser's drag does not work under a finger.
// A place that takes tasks is a drop zone (`taskDropZone`): it says what the task would become
// at a point (「12/10 14:00」 or 「12/10」), which rides beside the pointer (ui DragTag), and
// takes the drop. Both ways of carrying reach the same zone, so they cannot disagree.
// The card is the only thing that follows the pointer (the mouse's drag picture is blank: the browser's would be the
// whole row, its buttons and all); a zone that draws the task where it would land (the time grid's block) hides it.

import { setDragTag as setTag } from "./dragTag";
import { registerModuleState } from "./moduleState";
import { closestAtPoint, trackPointerDrag } from "./pointerDragSession";

export const TASK_DRAG_TYPE = "text/x-onden-task";

/** Whether a drag in progress carries a task (readable while dragging; the id is not). */
const dragCarriesTask = (event: React.DragEvent): boolean => Array.from(event.dataTransfer.types ?? []).includes(TASK_DRAG_TYPE);

/** The id of the task dropped, or "". */
const droppedTaskId = (event: React.DragEvent): string => event.dataTransfer.getData(TASK_DRAG_TYPE);

// Told when a task is picked up, by a finger (the hold lifted it) or the mouse: a panel that covers the calendar
// makes room for it.
const carryListeners = new Set<() => void>();
export function onTaskCarryStart(listener: () => void): () => void {
  carryListeners.add(listener);
  return () => { carryListeners.delete(listener); };
}
const announceCarry = () => { for (const listener of carryListeners) listener(); };

// ── The card beside the pointer: lib/dragTag (kept apart so the ui DragTag does not load the drag code) ──

const dragTagText = (title: string, where: string | null) => (where ? `${title} · ${where}` : title);

/** The card at a point over `zone` (none: over no zone): hidden where the zone draws the landing itself. */
const tagOver = (zone: TaskDropZone | null, id: string, title: string, x: number, y: number, at: Element | null) => {
  const where = zone ? zone.over(x, y, at, id, title) : null;
  setTag(zone?.drawsLanding && where ? null : { text: dragTagText(title, where), x, y });
};

// ── Drop zones ──────────────────────────────────────────────────────────────

export type TaskDropZone = {
  /** Task `id` is over the zone at a viewport point (`at`: the element under it): where it would land, in
   *  words, or null when it cannot land there. */
  over: (x: number, y: number, at: Element | null, id: string, title: string) => string | null;
  /** The zone draws the task where it would land itself: no card beside the pointer while it is over it. */
  drawsLanding?: boolean;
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

// The task the mouse is dragging (the drag data cannot be read until the drop).
let mouseId = "";
let mouseTitle = "";
// The mouse's drag events a zone has answered: the page-wide listener (the card over no zone) leaves them.
let answered: Event | null = null;
let blank: HTMLElement | null = null;

const followOutsideZones = (event: DragEvent) => {
  if (event === answered || !mouseId) return;
  setTag({ text: mouseTitle, x: event.clientX, y: event.clientY });
};
const stopFollowing = () => {
  window.removeEventListener("dragover", followOutsideZones);
  window.removeEventListener("dragend", stopFollowing);
  mouseId = "";
  setTag(null);
};

/** The mouse's drag over a zone: the same `over` / `drop` a finger reaches. */
export function taskDropHandlers(zone: TaskDropZone) {
  return {
    onDragOver: (event: React.DragEvent) => {
      if (!dragCarriesTask(event)) return;
      event.preventDefault();
      answered = event.nativeEvent;
      tagOver(zone, mouseId, mouseTitle, event.clientX, event.clientY, event.target as Element);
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
registerModuleState({ name: "taskDrag", scope: "ui", clear: () => { stopFollowing(); mouseTitle = ""; answered = null; touching = false; zones.clear(); } });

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
        onLift: () => { onLift?.(); announceCarry(); },
        onDrag: (x, y) => {
          const next = zoneAt(x, y);
          if (next !== zone) zone?.leave();
          zone = next;
          tagOver(zone, id, title, x, y, elementAt(x, y));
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
      mouseId = id;
      mouseTitle = title;
      event.dataTransfer.setData(TASK_DRAG_TYPE, id);
      event.dataTransfer.effectAllowed = "move";
      // A blank picture: the card is what follows the pointer, everywhere (the page-wide listener off the zones).
      if (typeof event.dataTransfer.setDragImage === "function") {
        if (!blank) { blank = document.createElement("div"); blank.style.cssText = "position:fixed;top:-10px;left:-10px;width:1px;height:1px"; }
        document.body.appendChild(blank);
        event.dataTransfer.setDragImage(blank, 0, 0);
        setTimeout(() => blank?.remove(), 0);
      }
      window.addEventListener("dragover", followOutsideZones);
      window.addEventListener("dragend", stopFollowing);
      // A tick later: a browser can drop a drag whose source moves while it is starting.
      setTimeout(announceCarry, 0);
    },
    onDragEnd: stopFollowing,
  };
}
