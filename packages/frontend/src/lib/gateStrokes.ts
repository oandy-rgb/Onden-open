import { paneNoteOf, elementAtPoint } from "./documentAccess";
import { onDocument } from "./globalEvents";
import { stillWhereMeant } from "./gateHeld";
import { inkSurfaces, type InkSurface } from "./inkSurfaces";
import type { InkInputAction, InkInputPolicy, InkPointerSample } from "./ink";

// Pen strokes made while the membership gate is still see-through: the board, page or PDF under it looks ready, but
// the gate takes the pointer. The pointer events are kept, in memory only, and handed back to the same drawing once
// the check passes, so the engine draws and saves them the way it does any stroke. Nothing is drawn or saved here.

/** Kept points before the gate is shown, so that nobody draws on into a check that does not end. */
const HELD_POINTS_LIMIT = 20_000;
const SHOWN_CLASS = "membership-gate--shown";

type Sample = { type: "pointerdown" | "pointermove" | "pointerup"; at: number; init: PointerEventInit };
/** A drawing the press may have been meant for. The gate hides what is on top (the workspace is inert), so every
 *  surface under the point is a candidate until the release can ask. */
type Candidate = { surface: InkSurface; note: string | null; sheet: string; place: ReturnType<InkSurface["place"]> };
type Stroke = { candidates: Candidate[]; samples: Sample[] };

/** Which drawing a surface shows within its note: the board, or the page of a book. */
const sheetOf = (el: Element) =>
  `${el.closest("[data-ink-canvas]")?.getAttribute("data-ink-canvas") ?? ""}/${el.closest("[data-page-key]")?.getAttribute("data-page-key") ?? ""}`;

function seeThrough(gate: Element): boolean {
  const colour = getComputedStyle(gate).backgroundColor;
  return colour === "" || colour === "transparent" || /^rgba\([^)]*,\s*0\)$|\/\s*0\)$/.test(colour);
}

function surfacesAt(x: number, y: number): InkSurface[] {
  return inkSurfaces().filter((s) => {
    const box = s.element.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return false;
    const style = getComputedStyle(s.element);
    return style.pointerEvents !== "none" && style.visibility !== "hidden" && s.inArea(x, y);
  });
}

const init = (e: PointerEvent): PointerEventInit => ({
  bubbles: true, cancelable: true, composed: true,
  pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
  clientX: e.clientX, clientY: e.clientY, button: e.button, buttons: e.buttons,
  pressure: e.pressure, tangentialPressure: e.tangentialPressure, tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist,
  width: e.width, height: e.height,
  ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
});

const pointer = (e: PointerEvent, inArea?: boolean): InkPointerSample => ({
  id: e.pointerId, kind: e.pointerType === "pen" || e.pointerType === "touch" ? e.pointerType : "mouse",
  x: e.clientX, y: e.clientY, t: e.timeStamp, button: e.button, inArea,
});

/** An event that keeps the time it first happened: palm rejection compares pen and finger times. */
function again({ type, at }: Sample, moved: PointerEventInit): PointerEvent {
  const event = new PointerEvent(type, moved);
  Object.defineProperty(event, "timeStamp", { value: at });
  return event;
}

/** Send one kept stroke to the same drawing, moved with it if the view moved meanwhile. A stroke still held down gets
 *  no end here: the engine takes the pointer over, and the rest of it arrives as usual. */
function replay(stroke: Stroke): void {
  for (const was of stroke.candidates) {
    const showing = inkSurfaces().filter((s) => stillWhereMeant(s.element, was.note) && sheetOf(s.element) === was.sheet);
    for (const surface of showing.includes(was.surface) ? [was.surface] : showing) {
      const now = surface.place();
      const k = now.scale / was.place.scale;
      const moved = ({ init: then }: Sample): PointerEventInit => ({
        ...then,
        clientX: now.x + (then.clientX! - was.place.x) * k,
        clientY: now.y + (then.clientY! - was.place.y) * k,
      });
      const start = moved(stroke.samples[0]!);
      // What is on top at the first point now says whether this drawing is what was drawn on. Nothing there at all:
      // the view scrolled the point off screen, and the drawing is still the same one.
      const top = elementAtPoint(start.clientX!, start.clientY!);
      if (top && !surface.element.contains(top)) continue;
      for (const sample of stroke.samples) (top ?? surface.element).dispatchEvent(again(sample, moved(sample)));
      return;
    }
  }
}

export class HeldStrokes {
  private strokes: Stroke[] = [];
  /** The engine's own rules, one per surface: which pointer draws, and what another landing meanwhile does to it. */
  private policies = new Map<InkSurface, InkInputPolicy>();
  /** Pointers that are down, each with the policy that judges it and its stroke if it draws one. */
  private down = new Map<number, { policy: InkInputPolicy; stroke?: Stroke }>();
  private points = 0;

  /** Keep what is drawn from now until the returned call. */
  listen(): () => void {
    const stops = [
      onDocument("pointerdown", (e) => this.press(e), true),
      onDocument("pointermove", (e) => this.move(e), true),
      onDocument("pointerup", (e) => this.end(e, false), true),
      onDocument("pointercancel", (e) => this.end(e, true), true),
    ];
    return () => stops.forEach((stop) => stop());
  }

  /** Give everything kept back to its drawing (`deliver`), or throw it away, and forget it. */
  release(deliver: boolean): void {
    const strokes = deliver ? this.strokes : [];
    this.strokes = [];
    this.policies.clear();
    this.down.clear();
    this.points = 0;
    strokes.forEach(replay);
  }

  private press(e: PointerEvent): void {
    const gate = e.target;
    // Only the scrim itself: its card and everything else keep their presses.
    if (!(gate instanceof Element) || !gate.classList.contains("membership-gate")) return;
    if (!seeThrough(gate) || this.points >= HELD_POINTS_LIMIT) return;
    const surfaces = surfacesAt(e.clientX, e.clientY);
    const first = surfaces[0];
    if (!first) return;
    const policy = this.policies.get(first) ?? first.policy();
    this.policies.set(first, policy);
    const entry: { policy: InkInputPolicy; stroke?: Stroke } = { policy };
    this.down.set(e.pointerId, entry);
    const actions = policy.down(pointer(e, true));
    this.discard(actions);
    if (!actions.some((a) => a.type === "draw-start")) return;
    entry.stroke = {
      candidates: surfaces.map((surface) => ({
        surface, note: paneNoteOf(surface.element), sheet: sheetOf(surface.element), place: surface.place(),
      })),
      samples: [],
    };
    this.strokes.push(entry.stroke);
    this.add(entry.stroke, "pointerdown", e);
  }

  private move(e: PointerEvent): void {
    const entry = this.down.get(e.pointerId);
    if (!entry) return;
    this.discard(entry.policy.move(pointer(e)));
    const coalesced = e.getCoalescedEvents?.() ?? [];
    for (const each of coalesced.length > 0 ? coalesced : [e]) if (entry.stroke) this.add(entry.stroke, "pointermove", each, e.target);
  }

  private end(e: PointerEvent, cancelled: boolean): void {
    const entry = this.down.get(e.pointerId);
    if (!entry) return;
    if (cancelled) this.discard([{ type: "draw-cancel", id: e.pointerId }]);
    if (entry.stroke) this.add(entry.stroke, "pointerup", e);
    this.discard(cancelled ? entry.policy.cancel(pointer(e)) : entry.policy.up(pointer(e)));
    this.down.delete(e.pointerId);
  }

  /** A stroke the rules call off (a second finger, a pen over a finger, the system taking the pointer) is not kept. */
  private discard(actions: InkInputAction[]): void {
    for (const action of actions) {
      if (action.type !== "draw-cancel") continue;
      const entry = this.down.get(action.id);
      if (!entry?.stroke) continue;
      this.strokes = this.strokes.filter((s) => s !== entry.stroke);
      entry.stroke = undefined;
    }
  }

  private add(stroke: Stroke, type: Sample["type"], e: PointerEvent, target = e.target): void {
    stroke.samples.push({ type, at: e.timeStamp, init: init(e) });
    this.points += 1;
    // The stroke in hand is kept to its end; the gate shows itself and no new one starts.
    if (this.points >= HELD_POINTS_LIMIT && target instanceof Element) target.closest(".membership-gate")?.classList.add(SHOWN_CLASS);
  }
}
