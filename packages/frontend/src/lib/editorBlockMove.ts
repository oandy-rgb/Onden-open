// Moving a block inside the note being edited (what a block is and where it may go: @onden/markdown/movable-blocks).
// Everything about it is here: the keys, dragging the paragraph handle (where it would land; lib/editorBlockSlot draws
// the room there), the mark on the block that will move, and the two arrows on a tapped picture.
//
//   extensions: [..., blockMove]
//   moveBlockAt(view, pos, -1)        one step up (1: down), as the keys and the menus do
//   dragBlock(view, pos, press, done) from the handle's pointerdown
//   carryBlock(view, pos, done)       the same drag, fed by another gesture (lib/editorBlockGrip, fingers and pens)
//   markBlock(view, pos)              frame the block at `pos` (null: none)
//
// A move is one transaction, so one undo. It takes with it the paragraph anchors (lib/editorAnchors), the folded
// headings and a caret that was inside. A folded section is one thing: nothing is put inside it.
// A tapped picture gets two arrows under it. What is framed is what would move: the picture's own selection
// (lib/editorEmbeds) when it is a block by itself, else the mark over the whole block. The arrows get room of their
// own inside that mark, and under a picture alone when the next line would be under them.
// The marks are boxes over the text, not decorations: they also cover a drawn table or picture, and write nothing
// into the content (no DOM selection, no IME disturbance).
// A drag picks the place nearest the pointer as the note stands without the slot, and reads the pointer the same way,
// so that the room it opens never changes the pick.

import { Annotation, EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { foldEffect, foldedRanges } from "@codemirror/language";
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { dropPlaces, movableBlockAt, moveBlockTo, moveBlockStep, type BlockMoveResult, type MovableBlock } from "@onden/markdown/movable-blocks";
import { blockSlot, setSlot, slotHeight, slotPreview, slotShift, type SlotPreview } from "./editorBlockSlot";
import { docString } from "./editorDocText";
import { movedAnchors } from "./editorAnchors";
import type { BlockMove } from "./editorChangeLog";
import { selectPicture } from "./editorEmbeds";
import { isCoarsePointer } from "./mediaQuery";
import { scrollerAt } from "./scrollerAt";
import { DRAG_SLOP_PX } from "./pointerDrag";
import { createEdgeAutoScroll } from "./touchHold";
import { BLOCK_MOVE_KEYS } from "./shortcuts";
import { t } from "./i18n";
import "./editorBlockMove.css";

type Span = { from: number; to: number };

/** On a move's transaction: the block moved, for the change log the save sends (lib/editorChangeLog). */
export const blockMoved = Annotation.define<BlockMove>();

/** Folds that moved with their blocks, so that undo can fold them where they were. */
const foldsMoved = StateEffect.define<{ now: readonly Span[]; was: readonly Span[] }>({
  map: ({ now, was }, changes) => {
    const map = (s: Span) => ({ from: changes.mapPos(s.from, 1), to: changes.mapPos(s.to, -1) });
    return { now: now.map(map), was: was.map(map) };
  },
});

/** The block at `pos`, if this note can be edited and there is one. */
export function movableAt(view: EditorView, pos: number): MovableBlock | null {
  return view.state.readOnly ? null : movableBlockAt(docString(view.state.doc), pos);
}

/** Whether `at` is out in the open: not inside a folded section. */
function unfolded(state: EditorState, at: number): boolean {
  let open = true;
  foldedRanges(state).between(at, at, (from, to) => { if (from < at && at <= to) open = false; });
  return open;
}

/** `keepAt`: the window y the moved block is to stand at (where a drag showed it); without it, it is only brought
 *  into view. */
function apply(view: EditorView, block: MovableBlock, moved: BlockMoveResult, keepAt?: number): void {
  const { state } = view;
  const changes = state.changes(moved.changes);
  const runOf = (pos: number) => moved.shifted.find((r) => pos >= r.from && pos <= r.to);
  const at = (pos: number) => { const run = runOf(pos); return run ? run.at + pos - run.from : changes.mapPos(pos, 1); };
  const was: Span[] = [];
  const now: Span[] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    const run = runOf(from);
    if (!run || from >= Math.min(to, run.to)) return;
    was.push({ from, to });
    now.push({ from: run.at + from - run.from, to: run.at + Math.min(to, run.to) - run.from });
  });
  view.dispatch({
    changes,
    selection: EditorSelection.create(state.selection.ranges.map((r) => EditorSelection.range(at(r.anchor), at(r.head))), state.selection.mainIndex),
    effects: [
      ...movedAnchors(state, moved.shifted),
      ...(was.length > 0 ? [foldsMoved.of({ now, was }), ...now.map((s) => foldEffect.of(s))] : []),
      ...(keepAt === undefined ? [EditorView.scrollIntoView(moved.shifted[0]!.at, { y: "nearest" })] : []),
    ],
    annotations: [isolateHistory.of("full"), blockMoved.of({ ...moved.shifted[0]!, kind: block.kind === "heading" ? "section" : "block" })],
    userEvent: "move.block",
  });
  if (keepAt === undefined) return;
  // What the block left above it has closed up: scroll by the difference. At the top of the note there is nowhere to go.
  view.requestMeasure({
    read: () => view.documentTop + view.lineBlockAt(moved.shifted[0]!.at).top - keepAt,
    write: (off) => { scrollerAt(view.scrollDOM).scrollTop += off; },
  });
}

/** Move the block at `pos` one place up (-1) or down (1); where it starts afterwards, or null when nothing moved. */
function stepBlock(view: EditorView, pos: number, direction: -1 | 1): number | null {
  const block = view.composing ? null : movableAt(view, pos);
  const moved = block && moveBlockStep(docString(view.state.doc), block, direction, (at) => unfolded(view.state, at));
  if (!block || !moved) return null;
  apply(view, block, moved);
  return moved.shifted[0]!.at;
}

/** `stepBlock` for the keys and menus. False when nothing moved. */
export function moveBlockAt(view: EditorView, pos: number, direction: -1 | 1): boolean {
  return stepBlock(view, pos, direction) !== null;
}

// ── room for a tapped picture's arrows ──────────────────────────────────────

const setRoom = StateEffect.define<number | null>();

class Room extends WidgetType {
  eq() { return true; }
  toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement("div");
    el.className = "cm-block-room";
    return el;
  }
}

/** An empty stretch after the line ending at the effect's position; gone with the next edit. */
const room = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged ? Decoration.none : value;
    for (const effect of tr.effects) {
      if (!effect.is(setRoom)) continue;
      next = effect.value === null ? Decoration.none : Decoration.set(Decoration.widget({ widget: new Room(), block: true, side: 1 }).range(effect.value));
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ── what is drawn over the text ─────────────────────────────────────────────

/** Where a span of lines stands, in the scroller's own coordinates. */
function boxOf(view: EditorView, span: Span) {
  const scroller = view.scrollDOM.getBoundingClientRect();
  const text = view.contentDOM.getBoundingClientRect();
  const y = view.documentTop - scroller.top + view.scrollDOM.scrollTop;
  const top = y + view.lineBlockAt(span.from).top;
  return { top, height: y + view.lineBlockAt(span.to).bottom - top, left: text.left - scroller.left + view.scrollDOM.scrollLeft, width: text.width };
}

/** How far the mark stands out from the text, so that its edge crosses no letter. */
const MARK_OUT = { x: 6, y: 2 };

/** Whether a place works is answered by reading the whole note again (moveBlockTo): a few milliseconds up to about this
 *  length, hundreds for a long list. In a longer note the drag asks only once the pointer rests this long, so that moving
 *  and scrolling stay smooth. */
const LIVE_AIM_MAX_CHARS = 8_000;
const REST_MS = 80;
/** How far left (the handle's margin) and right of the editor a release still counts as in it. */
const OUTSIDE_PX = { left: 72, right: 24 };

/** The part of the pane scrolling the note that can be seen, in window coordinates. */
function paneOf(view: EditorView): { top: number; bottom: number } {
  const el = scrollerAt(view.scrollDOM);
  // The page's own scroller is as tall as what it holds: what shows of it is its client height.
  if (el === view.dom.ownerDocument.scrollingElement) return { top: 0, bottom: el.clientHeight };
  const box = el.getBoundingClientRect();
  return { top: Math.max(box.top, 0), bottom: box.bottom };
}

/** The blank lines just before (`step` -1) or from (1) the start of line `from` in `text`. */
function blanksAt(text: string, from: number, step: -1 | 1): number {
  const lines = step < 0 ? text.slice(0, from).split("\n").slice(0, -1).reverse() : text.slice(from).split("\n");
  const full = lines.findIndex((line) => line.trim() !== "");
  return full < 0 ? 0 : full;
}

/** What parts `block`, moved to the spot `at`, from its neighbours beyond what already stands there: a blank line under
 *  it, and above it after the note's last line. */
function gapsAt(view: EditorView, block: MovableBlock, at: number, moved: BlockMoveResult): { above: number; below: number } {
  const changes = view.state.changes(moved.changes);
  const next = docString(changes.apply(view.state.doc));
  const from = moved.shifted[0]!.at;
  const end = next.indexOf("\n", from + block.to - block.from);
  const below = end < 0 || next.slice(end).trim() === "" ? 0 : blanksAt(next, end + 1, 1);
  const text = docString(view.state.doc);
  const above = at >= text.length ? Math.max(0, blanksAt(next, from, -1) - blanksAt(`${text}\n`, text.length + 1, -1)) : 0;
  return { above: above * view.defaultLineHeight, below: below * view.defaultLineHeight };
}

/** Where a block dragged in `view` could land, measured as the note stands without the slot. Heights are read from
 *  the editor each time (they become exact as lines are drawn), so scrolling needs no bookkeeping. */
function landings(view: EditorView, block: MovableBlock) {
  const text = docString(view.state.doc);
  const places = dropPlaces(text, block).filter((p) => unfolded(view.state, p.at));
  // In the order they stand; the block's own two edges mean "leave it".
  const spots: Array<{ at: number | null; edge?: "top" | "bottom" }> = [
    ...places.filter((p) => p.at < block.from), { at: null, edge: "top" }, { at: null, edge: "bottom" }, ...places.filter((p) => p.at > block.to),
  ];
  const tried = new Map<number, BlockMoveResult | null>();
  const end = text.length;
  /** How far down the note (from `documentTop`) a spot is. */
  const yOf = ({ at, edge }: (typeof spots)[number]): number => {
    const bottom = edge === "bottom" || at === end;
    const pos = edge === "top" ? block.from : edge === "bottom" ? block.to : at!;
    const line = view.lineBlockAt(Math.min(pos, end));
    return (bottom ? line.bottom : line.top) - slotShift(view, pos, bottom);
  };
  return {
    /** The nearest place to `y` that works; null to leave the block where it is. */
    aim(y: number): { at: number; moved: BlockMoveResult } | null {
      let low = 0;
      let high = spots.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (yOf(spots[mid]!) < y) low = mid + 1; else high = mid;
      }
      let above = low - 1;
      while (above >= 0 || low < spots.length) {
        const up = above >= 0 ? y - yOf(spots[above]!) : Infinity;
        const down = low < spots.length ? yOf(spots[low]!) - y : Infinity;
        const spot = up <= down ? spots[above--]! : spots[low++]!;
        if (spot.at === null) return null;
        let moved = tried.get(spot.at);
        if (moved === undefined) tried.set(spot.at, moved = moveBlockTo(text, block, { at: spot.at }));
        if (moved) return { at: spot.at, moved };
      }
      return null;
    },
    /** A point of the note as seen (from `documentTop`) as it is without the slot: inside the room is the room's own
     *  place, below it is that much higher. So the room that opens never moves what the pointer is on. */
    unslotted(y: number): number {
      const slot = view.state.field(blockSlot);
      return slot ? y - Math.min(Math.max(y - yOf({ at: slot.at }), 0), slotHeight(view)) : y;
    },
  };
}

function arrow(path: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", path);
  svg.append(line);
  return svg;
}

const overlay = ViewPlugin.fromClass(class {
  private marked: Span | null = null;
  /** A drag is under way: the marked block is the one lifted. */
  private lifted = false;
  /** The tapped picture: where its line starts, which picture of the line, and how many the line has. */
  private picked: { at: number; index: number; count: number } | null = null;
  /** Counts the taps on pictures, so that a press elsewhere lets go only of the one it saw. */
  private turn = 0;
  private readonly mark: HTMLElement;
  private readonly nudge: HTMLElement;
  private endDrag: (() => void) | null = null;
  /** While dragging: the note changed under it. */
  private dragChanged: ((u: ViewUpdate) => void) | null = null;

  constructor(readonly view: EditorView) {
    const doc = view.dom.ownerDocument;
    const box = (className: string) => { const el = doc.createElement("div"); el.className = className; el.hidden = true; view.scrollDOM.append(el); return el; };
    this.mark = box("cm-block-mark");
    this.nudge = box("cm-block-nudge");
    for (const [direction, label, path] of [[-1, "Move up", "M6 15l6-6 6 6"], [1, "Move down", "M6 9l6 6 6-6"]] as const) {
      const button = doc.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", t(label));
      button.title = t(label);
      button.append(arrow(path));
      button.addEventListener("pointerdown", (e) => e.preventDefault());
      button.addEventListener("click", () => this.step(direction));
      this.nudge.append(button);
    }
    view.dom.addEventListener("click", this.pickPicture);
    doc.addEventListener("pointerdown", this.pressElsewhere, true);
  }

  update(u: ViewUpdate) {
    if (u.docChanged) {
      // What was marked may be anything now; the arrows' own step picks its picture again afterwards.
      this.picked = null;
      this.marked = null;
      this.dragChanged?.(u);
    }
    if (u.docChanged || u.geometryChanged || u.viewportChanged) this.draw();
  }

  destroy() {
    this.endDrag?.();
    this.view.dom.removeEventListener("click", this.pickPicture);
    this.view.dom.ownerDocument.removeEventListener("pointerdown", this.pressElsewhere, true);
    this.mark.remove();
    this.nudge.remove();
  }

  show(block: Span | null) {
    if (!block && !this.marked) return;
    this.marked = block;
    this.draw();
  }

  /** The pictures of the line starting at `pos`, when they are drawn (only those near the screen are). */
  private picturesAt(pos: number): HTMLElement | null {
    const rows = this.view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-images");
    return [...rows].find((row) => this.view.posAtDOM(row.closest(".cm-embed")!) === pos) ?? null;
  }

  private draw() {
    this.view.requestMeasure({
      key: this,
      read: () => {
        const scroller = this.view.scrollDOM.getBoundingClientRect();
        const y = this.view.scrollDOM.scrollTop - scroller.top;
        const pictures = this.picked && this.picturesAt(this.picked.at);
        const alone = !!this.picked && this.isAlone(this.picked);
        const shown = this.picked ? (alone ? null : movableAt(this.view, this.picked.at)) : this.marked;
        const box = shown && shown.to <= this.view.state.doc.length ? boxOf(this.view, shown) : null;
        const mark = box && { top: box.top - MARK_OUT.y, height: box.height + 2 * MARK_OUT.y, left: box.left - MARK_OUT.x, width: box.width + 2 * MARK_OUT.x };
        const made = this.view.contentDOM.querySelector(".cm-block-room");
        const under = pictures && (made ? made.getBoundingClientRect().top : pictures.getBoundingClientRect().bottom + MARK_OUT.x);
        const arrows = under === null ? null : { ...boxOf(this.view, { from: 0, to: 0 }), top: under + y };
        const framed = alone ? pictures!.querySelectorAll("img")[this.picked!.index] ?? null : null;
        return { mark, arrows, pictures, framed, lifted: this.lifted };
      },
      write: ({ mark, arrows, pictures, framed, lifted }) => {
        const put = (el: HTMLElement, at: { top: number; left: number; width: number; height?: number } | null) => {
          el.hidden = !at;
          if (!at) return;
          el.style.top = `${at.top}px`;
          el.style.left = `${at.left}px`;
          el.style.width = `${at.width}px`;
          if (at.height !== undefined) el.style.height = `${at.height}px`;
        };
        put(this.mark, mark);
        this.mark.classList.toggle("is-lifted", lifted);
        put(this.nudge, arrows && { top: arrows.top, left: arrows.left, width: arrows.width });
        // A moved picture is a new element, and a press on the arrows counts as a press elsewhere to the old one.
        if (pictures) selectPicture(this.view.contentDOM, framed);
      },
    });
  }

  // ── a tapped picture (a touch tap leaves the caret where it was, so the bar's buttons are not about it) ──

  /** Whether the picture is the whole of what would move: then its own frame says so, else the block is marked. */
  private isAlone({ at, count }: { at: number; count: number }): boolean {
    const block = movableAt(this.view, at);
    const line = this.view.state.doc.lineAt(at);
    return count === 1 && !!block && block.from === line.from && block.to === line.to;
  }

  /** Show the arrows for a tapped picture, making room for them unless a blank line under a lone picture is room. */
  private pick(picture: { at: number; index: number; count: number }) {
    const { doc } = this.view.state;
    const line = doc.lineAt(picture.at);
    const crowded = line.number < doc.lines && doc.line(line.number + 1).text.trim() !== "";
    this.turn++;
    this.picked = picture;
    this.marked = null;
    this.view.dispatch({ effects: setRoom.of(crowded || !this.isAlone(picture) ? line.to : null) });
    this.draw();
  }

  private unpick() {
    this.picked = null;
    if (!this.view.dom.isConnected) return;
    if (this.view.state.field(room).size > 0) this.view.dispatch({ effects: setRoom.of(null) });
    this.draw();
  }

  private readonly pickPicture = (e: Event) => {
    const target = e.target;
    if (!(target instanceof HTMLImageElement) || !isCoarsePointer()) return;
    const row = target.closest<HTMLElement>(".cm-md-images");
    if (!row) return;
    const at = this.view.posAtDOM(row.closest(".cm-embed")!);
    const pictures = [...row.querySelectorAll("img")];
    if (movableAt(this.view, at)) this.pick({ at, index: pictures.indexOf(target), count: pictures.length });
  };

  private readonly pressElsewhere = (e: Event) => {
    if (!this.picked || (e.target instanceof Node && this.nudge.contains(e.target))) return;
    const turn = this.turn;
    const doc = this.view.dom.ownerDocument;
    // After this press's click: taking the room away first would move what is being pressed.
    const over = () => {
      doc.removeEventListener("pointerup", over, true);
      doc.removeEventListener("pointercancel", over, true);
      setTimeout(() => { if (this.turn === turn) this.unpick(); });
    };
    doc.addEventListener("pointerup", over, true);
    doc.addEventListener("pointercancel", over, true);
  };

  private step(direction: -1 | 1) {
    const was = this.picked;
    const block = was && movableAt(this.view, was.at);
    if (!was || !block) return;
    const from = stepBlock(this.view, was.at, direction);
    if (from === null) this.draw();
    else this.pick({ ...was, at: from + was.at - block.from });
  }

  // ── dragging a block, by the handle or the grip ──

  carry(pos: number, done: (dragged: boolean) => void): BlockCarry | null {
    const view = this.view;
    let block = view.composing ? null : movableAt(view, pos);
    if (!block) return null;
    this.endDrag?.();
    const doc = view.dom.ownerDocument;
    const win = doc.defaultView!;
    let dragged = false;
    let at = { clientX: 0, clientY: 0 };
    let spots: ReturnType<typeof landings> | null = null;
    let preview: SlotPreview | null = null;
    let target: BlockMoveResult | null = null;
    const outside = () => {
      const box = view.dom.getBoundingClientRect();
      const pane = paneOf(view);
      return at.clientX < box.left - OUTSIDE_PX.left || at.clientX > box.right + OUTSIDE_PX.right || at.clientY < pane.top || at.clientY > pane.bottom;
    };
    const aim = () => {
      if (!dragged || !spots || !preview) return;
      const found = outside() ? null : spots.aim(spots.unslotted(at.clientY - view.documentTop));
      target = found?.moved ?? null;
      const slot = view.state.field(blockSlot);
      if ((slot?.at ?? null) !== (found?.at ?? null)) view.dispatch({ effects: setSlot.of(found && { ...preview, at: found.at, ...gapsAt(view, block!, found.at, found.moved) }) });
    };
    let rest: ReturnType<typeof setTimeout> | undefined;
    /** `aim`, at once or when the pointer rests (LIVE_AIM_MAX_CHARS). */
    const follow = () => {
      if (view.state.doc.length <= LIVE_AIM_MAX_CHARS) return aim();
      clearTimeout(rest);
      rest = setTimeout(aim, REST_MS);
    };
    // It reports every frame at an edge, moved or not: the scroll events below say when something did move.
    const scroll = createEdgeAutoScroll(() => dragged && this.endDrag !== null, () => {}, { list: () => scrollerAt(view.scrollDOM) });
    const lift = () => {
      if (dragged) return;
      dragged = true;
      preview = slotPreview(view, block!);
      spots = landings(view, block!);
      this.marked = block;
      this.lifted = true;
      this.draw();
      doc.body.classList.add("cm-block-dragging");
    };
    const end = () => {
      this.endDrag = null;
      this.dragChanged = null;
      doc.removeEventListener("scroll", follow, true);
      clearTimeout(rest);
      win.removeEventListener("blur", end);
      scroll.stop();
      doc.body.classList.remove("cm-block-dragging");
      this.marked = null;
      this.lifted = false;
      if (view.state.field(blockSlot)) view.dispatch({ effects: setSlot.of(null) });
      this.draw();
      done(dragged);
    };
    const drop = (point: Point) => {
      at = { clientX: point.clientX, clientY: point.clientY };
      // Picked afresh where it is let go (in a long note the open room may not be there yet), among places that work.
      aim();
      const chosen = target;
      const dropped = block!;
      const shownAt = view.contentDOM.querySelector(".cm-block-slot-frame")?.getBoundingClientRect().top;
      end();
      if (chosen && !view.state.readOnly) apply(view, dropped, chosen, shownAt);
    };
    // Someone else's edit under the drag: it goes on when the dragged block is still the same block, else it is given up.
    this.dragChanged = (u) => {
      const was = block!;
      const next = movableBlockAt(docString(u.state.doc), u.changes.mapPos(was.from, 1));
      const same = next && next.from === u.changes.mapPos(was.from, 1) && next.to === u.changes.mapPos(was.to, -1)
        && u.state.sliceDoc(next.from, next.to) === u.startState.sliceDoc(was.from, was.to);
      if (same) block = next;
      spots = null;
      target = null;
      // Nothing can be dispatched while the editor is updating.
      queueMicrotask(() => {
        if (this.endDrag !== end) return;
        if (!same) return end();
        if (!dragged) return;
        spots = landings(view, block!);
        this.marked = block;
        this.draw();
        follow();
      });
    };
    doc.addEventListener("scroll", follow, true);
    win.addEventListener("blur", end);
    this.endDrag = end;
    return {
      lift,
      move: (point) => {
        if (this.endDrag !== end) return;
        at = { clientX: point.clientX, clientY: point.clientY };
        lift();
        scroll.start(at.clientX, at.clientY);
        follow();
      },
      drop: (point) => { if (this.endDrag === end) drop(point); },
      end: () => { if (this.endDrag === end) end(); },
    };
  }

  /** The handle's drag, with a mouse: it starts once the pointer has gone DRAG_SLOP_PX from the press. */
  drag(pos: number, press: Point, done: (dragged: boolean) => void): (() => void) | null {
    const doc = this.view.dom.ownerDocument;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < DRAG_SLOP_PX) return;
      moved = true;
      carry?.move(e);
    };
    const drop = (e: PointerEvent) => carry?.drop(e);
    const cancel = () => carry?.end();
    const carry = this.carry(pos, (dragged) => {
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("pointerup", drop);
      doc.removeEventListener("pointercancel", cancel);
      done(dragged);
    });
    if (!carry) return null;
    doc.addEventListener("pointermove", move);
    doc.addEventListener("pointerup", drop);
    doc.addEventListener("pointercancel", cancel);
    return cancel;
  }
});

/** A point in the window, as a pointer event has it. */
type Point = { clientX: number; clientY: number };

/** One drag of a block, for whatever gesture holds it. `lift` takes the block up where it stands; `move` carries it
 *  (and lifts it first if need be); `drop` puts it down at the point; `end` gives the drag up. All but `lift` do
 *  nothing once the drag is over. */
export type BlockCarry = { lift: () => void; move: (at: Point) => void; drop: (at: Point) => void; end: () => void };

/** Start carrying the block at `pos`; null when there is nothing to carry. `done(true)` when the drag is over after the
 *  block was lifted, `done(false)` when it never was. */
export function carryBlock(view: EditorView, pos: number, done: (dragged: boolean) => void): BlockCarry | null {
  return view.plugin(overlay)?.carry(pos, done) ?? null;
}

/** Frame the block at `pos` as the one that would move; null takes the frame away. */
export function markBlock(view: EditorView, pos: number | null): void {
  view.plugin(overlay)?.show(pos === null ? null : movableAt(view, pos));
}

/** Drag the block at `pos` from a press on its handle. `done(true)` after a drag, `done(false)` after a plain click.
 *  Returns the way to give the drag up (the handle's Esc), or null when there is nothing to drag. */
export function dragBlock(view: EditorView, pos: number, press: { clientX: number; clientY: number }, done: (dragged: boolean) => void): (() => void) | null {
  return view.plugin(overlay)?.drag(pos, press, done) ?? null;
}

export const blockMove: Extension = [
  room,
  blockSlot,
  overlay,
  invertedEffects.of((tr) => tr.effects.flatMap((e) => (e.is(foldsMoved)
    ? [foldsMoved.of({ now: e.value.was, was: e.value.now }), ...e.value.was.map((s) => foldEffect.of(s))]
    : []))),
  Prec.high(keymap.of(([["up", -1], ["down", 1]] as const).map(([name, direction]) => ({
    ...BLOCK_MOVE_KEYS[name],
    // Taken even when the block is at the end of its road: the keys mean one thing in the editor.
    run: (view: EditorView) => {
      const { head } = view.state.selection.main;
      if (!movableAt(view, head)) return false;
      moveBlockAt(view, head, direction);
      return true;
    },
  })))),
];
