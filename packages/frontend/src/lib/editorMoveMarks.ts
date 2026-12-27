// A small mark left of each paragraph a merge placed otherwise than one side had it (lib/data moveNotes). A tap asks the host to show what happened. It is a
// decoration, never part of the note. A paragraph is found by how it starts; one that was reworded since, or that starts like another, gets no mark (the line
// above the note still tells of it).
import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { t } from "./i18n";

/** How each marked paragraph starts (its first line, or the start of a long one). */
export const setMoveMarks = StateEffect.define<readonly string[]>();

class Mark extends WidgetType {
  constructor(readonly onOpen: () => void) { super(); }
  eq() { return true; }
  toDOM() {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "cm-move-mark";
    el.textContent = "↕";
    el.setAttribute("aria-label", t("How this paragraph was moved"));
    el.addEventListener("mousedown", (e) => e.preventDefault()); // the editor keeps the focus, and a phone its keyboard
    el.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); this.onOpen(); });
    return el;
  }
  ignoreEvent() { return true; }
}

function build(state: EditorState, starts: readonly string[], mark: Mark): DecorationSet {
  if (starts.length === 0) return Decoration.none;
  const at = new Map<string, number[]>(starts.map((s) => [s, []]));
  const lengths = [...new Set(starts.map((s) => s.length))];
  let from = 0;
  for (const line of state.doc.iterLines()) {
    for (const n of lengths) if (n <= line.length) at.get(line.slice(0, n))?.push(from);
    from += line.length + 1;
  }
  const lines = [...new Set([...at.values()].filter((p) => p.length === 1).map((p) => p[0]!))].sort((a, b) => a - b);
  return Decoration.set(lines.flatMap((pos): Range<Decoration>[] => [
    Decoration.line({ class: "cm-move-mark-line" }).range(pos),
    Decoration.widget({ widget: mark, side: -1 }).range(pos),
  ]), true);
}

const theme = EditorView.baseTheme({
  ".cm-move-mark-line": { position: "relative" },
  ".cm-move-mark": {
    position: "absolute", left: "-14px", top: "0.2em", width: "14px", padding: "0", border: "0", background: "transparent",
    color: "var(--ac-accent)", font: "inherit", fontSize: "0.8em", cursor: "pointer",
  },
  // The tap target is wider than the mark, without making the line taller.
  ".cm-move-mark::after": { content: '""', position: "absolute", inset: "-10px -4px -10px -14px" },
});

/** Put into the editor's extensions; the marks come with `setMoveMarks`. */
export function moveMarks(onOpen: () => void): Extension {
  const mark = new Mark(onOpen);
  const field = StateField.define<{ starts: readonly string[]; marks: DecorationSet }>({
    create: () => ({ starts: [], marks: Decoration.none }),
    update(value, tr) {
      const set = tr.effects.find((e) => e.is(setMoveMarks));
      const starts = set ? set.value as readonly string[] : value.starts;
      if (!set && (!tr.docChanged || starts.length === 0)) return value;
      return { starts, marks: build(tr.state, starts, mark) };
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.marks),
  });
  return [field, theme];
}
