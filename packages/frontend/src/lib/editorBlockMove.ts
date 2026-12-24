// Moving a block inside the note being edited (what a block is and where it may go: @onden/markdown/movable-blocks).
// Everything about it is here: the keys, dragging the paragraph handle, the mark on the block that will move, the line
// where it will land, and the two arrows on a tapped picture.
//
//   extensions: [..., blockMove]
//   moveBlockAt(view, pos, -1)        one step up (1: down), as the keys and the menus do
//   dragBlock(view, pos, press, done) from the handle's pointerdown
//   markBlock(view, pos)              frame the block at `pos` (null: none)
//
// A move is one transaction, so one undo. It takes with it the paragraph anchors (lib/editorAnchors), the folded
// headings and a caret that was inside. A folded section is one thing: nothing is put inside it.
// A tapped picture gets two arrows under it. What is framed is what would move: the picture's own selection
// (lib/editorEmbeds) when it is a block by itself, else the mark over the whole block. The arrows get room of their
// own inside that mark, and under a picture alone when the next line would be under them.
// The marks are boxes over the text, not decorations: they also cover a drawn table or picture, and write nothing
// into the content (no DOM selection, no IME disturbance).

import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { foldEffect, foldedRanges } from "@codemirror/language";
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { dropPlaces, movableBlockAt, moveBlockTo, moveBlockStep, type BlockMoveResult, type MovableBlock } from "@onden/markdown/movable-blocks";
import { docString } from "./editorDocText";
import { movedAnchors } from "./editorAnchors";
import { selectPicture } from "./editorEmbeds";
import { isCoarsePointer } from "./mediaQuery";
import { BLOCK_MOVE_KEYS } from "./shortcuts";
import { t } from "./i18n";
import "./editorBlockMove.css";

type Span = { from: number; to: number };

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

function apply(view: EditorView, moved: BlockMoveResult): void {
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
      EditorView.scrollIntoView(moved.shifted[0]!.at, { y: "nearest" }),
    ],
    annotations: isolateHistory.of("full"),
    userEvent: "move.block",
  });
}

/** Move the block at `pos` one place up (-1) or down (1); where it starts afterwards, or null when nothing moved. */
function stepBlock(view: EditorView, pos: number, direction: -1 | 1): number | null {
  const block = view.composing ? null : movableAt(view, pos);
  const moved = block && moveBlockStep(docString(view.state.doc), block, direction, (at) => unfolded(view.state, at));
  if (!moved) return null;
  apply(view, moved);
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

/** The line a block dropped at `at` would be drawn on, in window coordinates. */
function placeY(view: EditorView, at: number): number {
  const end = view.state.doc.length;
  return view.documentTop + (at >= end ? view.lineBlockAt(end).bottom : view.lineBlockAt(at).top);
}

/** A press must move this far before it is a drag and not a click. */
const DRAG_START_PX = 4;
/** This close to the edge of what scrolls, a drag scrolls it. */
const EDGE_PX = 48;
const SCROLL_STEP_PX = 12;

/** What scrolls the note: the editor itself, or whatever around it does. */
function scrollerOf(view: EditorView): HTMLElement | null {
  for (let el: HTMLElement | null = view.scrollDOM; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return view.dom.ownerDocument.scrollingElement as HTMLElement | null;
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
  private dropY: number | null = null;
  /** The tapped picture: where its line starts, which picture of the line, and how many the line has. */
  private picked: { at: number; index: number; count: number } | null = null;
  /** Counts the taps on pictures, so that a press elsewhere lets go only of the one it saw. */
  private turn = 0;
  private readonly mark: HTMLElement;
  private readonly line: HTMLElement;
  private readonly nudge: HTMLElement;
  private endDrag: (() => void) | null = null;

  constructor(readonly view: EditorView) {
    const doc = view.dom.ownerDocument;
    const box = (className: string) => { const el = doc.createElement("div"); el.className = className; el.hidden = true; view.scrollDOM.append(el); return el; };
    this.mark = box("cm-block-mark");
    this.line = box("cm-block-drop");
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
      // Someone else's edit under a drag: what was aimed at may be gone.
      this.endDrag?.();
      // What was marked may be anything now; the arrows' own step picks its picture again afterwards.
      this.picked = null;
      this.marked = null;
    }
    if (u.docChanged || u.geometryChanged || u.viewportChanged) this.draw();
  }

  destroy() {
    this.endDrag?.();
    this.view.dom.removeEventListener("click", this.pickPicture);
    this.view.dom.ownerDocument.removeEventListener("pointerdown", this.pressElsewhere, true);
    this.mark.remove();
    this.line.remove();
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
        const drop = this.dropY === null ? null : { ...boxOf(this.view, { from: 0, to: 0 }), top: this.dropY + y };
        const made = this.view.contentDOM.querySelector(".cm-block-room");
        const under = pictures && (made ? made.getBoundingClientRect().top : pictures.getBoundingClientRect().bottom + MARK_OUT.x);
        const arrows = under === null ? null : { ...boxOf(this.view, { from: 0, to: 0 }), top: under + y };
        const framed = alone ? pictures!.querySelectorAll("img")[this.picked!.index] ?? null : null;
        return { mark, drop, arrows, pictures, framed };
      },
      write: ({ mark, drop, arrows, pictures, framed }) => {
        const put = (el: HTMLElement, at: { top: number; left: number; width: number; height?: number } | null) => {
          el.hidden = !at;
          if (!at) return;
          el.style.top = `${at.top}px`;
          el.style.left = `${at.left}px`;
          el.style.width = `${at.width}px`;
          if (at.height !== undefined) el.style.height = `${at.height}px`;
        };
        put(this.mark, mark);
        put(this.line, drop && { top: drop.top, left: drop.left, width: drop.width });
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

  // ── dragging the handle ──

  drag(pos: number, press: { clientX: number; clientY: number }, done: (dragged: boolean) => void): (() => void) | null {
    const view = this.view;
    const block = view.composing ? null : movableAt(view, pos);
    if (!block) return null;
    this.endDrag?.();
    const doc = view.dom.ownerDocument;
    const win = doc.defaultView!;
    const text = docString(view.state.doc);
    const places = dropPlaces(text, block).filter((p) => unfolded(view.state, p.at));
    let dragged = false;
    let y = press.clientY;
    let target: BlockMoveResult | null = null;
    let frame = 0;
    const aim = () => {
      // The nearest place that works; the block's own two edges mean "leave it".
      const near = [
        ...places.map((p) => ({ at: p.at as number | null, y: placeY(view, p.at) })),
        { at: null, y: placeY(view, block.from) },
        { at: null, y: view.documentTop + view.lineBlockAt(block.to).bottom },
      ].sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y));
      target = null;
      this.dropY = null;
      for (const candidate of near) {
        if (candidate.at === null) break;
        target = moveBlockTo(text, block, { at: candidate.at });
        if (target) { this.dropY = candidate.y; break; }
      }
      this.draw();
    };
    const scroll = () => {
      const el = scrollerOf(view);
      if (el) {
        // The page's own scroller is as tall as what it holds: what shows of it is its client height.
        const box = el === doc.scrollingElement ? { top: 0, bottom: el.clientHeight } : el.getBoundingClientRect();
        const speed = y < Math.max(box.top, 0) + EDGE_PX ? -SCROLL_STEP_PX : y > box.bottom - EDGE_PX ? SCROLL_STEP_PX : 0;
        const before = el.scrollTop;
        el.scrollTop += speed;
        if (el.scrollTop !== before) aim();
      }
      frame = win.requestAnimationFrame(scroll);
    };
    const move = (e: PointerEvent) => {
      if (!dragged && Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < DRAG_START_PX) return;
      if (!dragged) {
        dragged = true;
        this.marked = block;
        frame = win.requestAnimationFrame(scroll);
      }
      y = e.clientY;
      aim();
    };
    const end = () => {
      this.endDrag = null;
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("pointerup", drop);
      doc.removeEventListener("pointercancel", end);
      win.cancelAnimationFrame(frame);
      this.marked = null;
      this.dropY = null;
      this.draw();
      done(dragged);
    };
    const drop = () => {
      const chosen = target;
      end();
      if (chosen && !view.state.readOnly) apply(view, chosen);
    };
    doc.addEventListener("pointermove", move);
    doc.addEventListener("pointerup", drop);
    doc.addEventListener("pointercancel", end);
    this.endDrag = end;
    return end;
  }
});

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
