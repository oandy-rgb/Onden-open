// Other people's carets and selections in a live-editing room: a coloured caret with a name that fades after a moment,
// and a tinted selection. The positions follow every change of the text (what the person types, what others type), so a caret
// stays on the letter it was on. The name sits above its caret and is hidden whenever it would cover the words next to the
// reader's own caret (measured on the page, so a wrapped line and a phone's narrow column are handled the same way).

import { type Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

import { labelCovers } from "./labelPlacement";

export type RemoteCursor = {
  clientId: string;
  name: string;
  /** 0–5: which of the six colours (collab.css). */
  slot: number;
  anchor: number;
  head: number;
  /** Counts the moves of this caret; a new move shows the name again. */
  stamp: number;
};

export const setRemoteCursors = StateEffect.define<readonly RemoteCursor[]>();

export const remoteCursors = StateField.define<readonly RemoteCursor[]>({
  create: () => [],
  update(cursors, tr) {
    for (const e of tr.effects) if (e.is(setRemoteCursors)) return e.value;
    if (!tr.docChanged || cursors.length === 0) return cursors;
    return cursors.map((c) => ({ ...c, anchor: tr.changes.mapPos(c.anchor, -1), head: tr.changes.mapPos(c.head, -1) }));
  },
});

class CaretWidget extends WidgetType {
  constructor(readonly cursor: RemoteCursor) { super(); }
  eq(other: CaretWidget): boolean {
    return other.cursor.clientId === this.cursor.clientId && other.cursor.name === this.cursor.name && other.cursor.slot === this.cursor.slot
      && other.cursor.stamp === this.cursor.stamp;
  }
  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const caret = doc.createElement("span");
    caret.className = `cm-collab-caret cm-collab-slot-${this.cursor.slot % 6}`;
    caret.setAttribute("aria-hidden", "true");
    const label = doc.createElement("span");
    label.className = "cm-collab-label";
    // The name is drawn by the stylesheet (content: attr), not as text: it is never part of the note's text, so
    // selecting, searching in the page, or reading the editor out does not pick it up.
    label.setAttribute("data-name", this.cursor.name);
    caret.appendChild(label);
    return caret;
  }
  // The caret is drawn by the page, never reached by the pointer.
  ignoreEvent(): boolean { return true; }
}

function decorations(view: EditorView): DecorationSet {
  const cursors = view.state.field(remoteCursors, false) ?? [];
  if (cursors.length === 0) return Decoration.none;
  const doc = view.state.doc;
  const items: { from: number; to: number; deco: Decoration }[] = [];
  for (const c of cursors) {
    const anchor = Math.min(c.anchor, doc.length), head = Math.min(c.head, doc.length);
    const from = Math.min(anchor, head), to = Math.max(anchor, head);
    if (from < to) items.push({ from, to, deco: Decoration.mark({ class: `cm-collab-selection cm-collab-slot-${c.slot % 6}` }) });
    items.push({ from: head, to: head, deco: Decoration.widget({ widget: new CaretWidget(c), side: head >= anchor ? 1 : -1 }) });
  }
  items.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide);
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to, deco } of items) builder.add(from, to, deco);
  return builder.finish();
}

const HIDDEN = "cm-collab-label-hidden";
const measureKey = {};

/** Draws `remoteCursors`. */
export const cursorDecorations: Extension = [
  remoteCursors,
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(readonly view: EditorView) { this.decorations = decorations(view); this.measure(); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(setRemoteCursors)))) this.decorations = decorations(update.view);
      // Where the names fall on the page depends on the reader's caret, wrapping and scrolling: measured after each of these.
      if (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(setRemoteCursors)))) this.measure();
    }
    measure() {
      this.view.requestMeasure({
        key: measureKey,
        read: (view) => {
          const mine = view.coordsAtPos(view.state.selection.main.head);
          return { mine: mine ? { left: mine.left, right: mine.right, top: mine.top, bottom: mine.bottom } : null, labels: [...view.dom.querySelectorAll<HTMLElement>(".cm-collab-label")].map((el) => ({ el, box: el.getBoundingClientRect() })) };
        },
        write: ({ mine, labels }) => {
          for (const { el, box } of labels) el.classList.toggle(HIDDEN, mine !== null && labelCovers(mine, box));
        },
      });
    }
  }, { decorations: (plugin) => plugin.decorations }),
];
