// The room a dragged block opens where it would land (lib/editorBlockMove picks where): a block widget holding a faint
// copy of what is being dragged. It only shows: no text changes, nothing enters undo history or a save.

import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { blockWordLines, type MovableBlock } from "@onden/markdown/movable-blocks";
import { t } from "./i18n";
import { firstLine } from "./noteLabel";

/** The most a slot takes: a longer block is named instead of drawn, so that the page does not jump. */
const SLOT_MAX_PX = 200;
/** What a one-line summary takes over its line. */
const SUMMARY_PAD_PX = 16;

/** What stands in the slot, made once when the drag starts, and how tall the slot is. */
export type SlotPreview = { dom: HTMLElement; height: number };
/** A slot before the line starting at `at` (the document's length: after its last line). `above` and `below` are the
 *  room that will part the dropped block from its neighbours, so that the release moves nothing under it. */
export type Slot = SlotPreview & { at: number; above: number; below: number };

const totalOf = (slot: Slot) => slot.above + slot.height + slot.below;

export const setSlot = StateEffect.define<Slot | null>();

class SlotWidget extends WidgetType {
  constructor(readonly slot: Slot) { super(); }
  eq(other: SlotWidget) { const s = other.slot; return s.dom === this.slot.dom && s.above === this.slot.above && s.below === this.slot.below; }
  get estimatedHeight() { return totalOf(this.slot); }
  toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement("div");
    el.className = "cm-block-slot";
    el.setAttribute("aria-hidden", "true");
    // Fixed, so that where everything else stands is known before the browser has measured it.
    el.style.height = `${totalOf(this.slot)}px`;
    el.style.paddingTop = `${this.slot.above}px`;
    this.slot.dom.style.height = `${this.slot.height}px`;
    el.append(this.slot.dom);
    return el;
  }
}

export const blockSlot = StateField.define<Slot | null>({
  create: () => null,
  update(value, tr) {
    let next = value && tr.docChanged ? { ...value, at: tr.changes.mapPos(value.at, 1) } : value;
    for (const effect of tr.effects) if (effect.is(setSlot)) next = effect.value;
    return next;
  },
  provide: (field) => EditorView.decorations.compute([field], (state) => {
    const slot = state.field(field);
    if (!slot) return Decoration.none;
    const end = slot.at >= state.doc.length;
    const pos = end ? state.doc.length : state.doc.lineAt(slot.at).from;
    return Decoration.set(Decoration.widget({ widget: new SlotWidget(slot), block: true, side: end ? 1 : -1 }).range(pos));
  }),
});

/** How much of the editor's height the open slot is, as the editor has it: its own measure, not the one asked for, so
 *  that taking it away gives exactly where things stood. */
export function slotHeight(view: EditorView): number {
  const slot = view.state.field(blockSlot);
  if (!slot) return 0;
  const { type } = view.lineBlockAt(Math.min(slot.at, view.state.doc.length));
  const part = Array.isArray(type) ? type.find((block) => block.widget instanceof SlotWidget) : null;
  return part?.height ?? 0;
}

/** How far the open slot pushes down the top (`bottom`: the bottom edge) of the line at `pos`: what `lineBlockAt` says
 *  there, less this, is where it stands without the slot. */
export function slotShift(view: EditorView, pos: number, bottom: boolean): number {
  const slot = view.state.field(blockSlot);
  if (!slot) return 0;
  const end = view.state.doc.length;
  // A line's own box holds a slot before it, so its top does not move; a slot after the last line is under its bottom.
  const under = bottom ? slot.at < pos || (slot.at >= end && pos >= end) : slot.at < pos;
  return under ? slotHeight(view) : 0;
}

/** 「title ＋12 段」 for a block too long to draw. */
function summaryOf(source: string, kind: MovableBlock["kind"]): { title: string; more: string } {
  const lines = source.split("\n").filter((line) => line.trim() !== "");
  const title = firstLine(blockWordLines(source));
  // Blank lines part a section's or an item's paragraphs; in code and tables they mean nothing.
  const paragraphs = kind === "heading" || kind === "listItem" || kind === "quote"
    ? source.split(/\n\s*\n/).filter((part) => part.trim() !== "").length - 1 : 0;
  const more = paragraphs > 0 ? t("+{n} more paragraphs", { n: paragraphs })
    : lines.length > 1 ? t("+{n} more lines", { n: lines.length - 1 }) : "";
  return { title, more };
}

/** A copy of the drawn elements: pictures are not fetched again, and a canvas keeps what is painted on it. */
function copyOf(drawn: readonly Element[]): HTMLElement[] {
  return drawn.map((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    const canvases = element.querySelectorAll("canvas");
    copy.querySelectorAll("canvas").forEach((canvas, i) => canvas.getContext("2d")?.drawImage(canvases[i]!, 0, 0));
    return copy;
  });
}

/** What `block` looks like in a slot. Call it while the block is as the person last saw it (before the drag marks it). */
export function slotPreview(view: EditorView, block: MovableBlock): SlotPreview {
  const doc = view.dom.ownerDocument;
  // The frame stands out from what is shown, so that its words stay in line with the note's.
  const frame = doc.createElement("div");
  frame.className = "cm-block-slot-frame";
  const dom = frame.appendChild(doc.createElement("div"));
  dom.className = "cm-block-slot-body";
  const tall = view.lineBlockAt(block.to).bottom - view.lineBlockAt(block.from).top;
  // Only what is near the screen is drawn.
  const drawn = view.viewport.from <= block.from && view.viewport.to >= block.to;
  if (drawn && (tall <= SLOT_MAX_PX || block.kind === "picture")) {
    const elements = [...view.contentDOM.children].filter((el) => {
      if (el.matches(".cm-block-slot, .cm-block-room, .cm-gap")) return false;
      const at = view.posAtDOM(el);
      return at >= block.from && at <= block.to;
    });
    if (elements.length > 0) {
      // A large picture is drawn small rather than named.
      dom.classList.toggle("is-shrunk", tall > SLOT_MAX_PX);
      dom.style.setProperty("--slot-max", `${SLOT_MAX_PX}px`);
      dom.append(...copyOf(elements));
      frame.classList.toggle("is-picture", block.kind === "picture");
      return { dom: frame, height: Math.min(tall, SLOT_MAX_PX) };
    }
  }
  const { title, more } = summaryOf(view.state.sliceDoc(block.from, block.to), block.kind);
  dom.classList.add("is-summary");
  for (const [className, text] of [["cm-block-slot-title", title], ["cm-block-slot-more", more]] as const) {
    const part = doc.createElement("span");
    part.className = className;
    part.textContent = text;
    dom.append(part);
  }
  return { dom: frame, height: view.defaultLineHeight + SUMMARY_PAD_PX };
}
