import { Facet, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { composingSafeDecorations } from "./editorComposing";
import { editorAnchorsField, editorAnchorsOf } from "./editorAnchors";
import { taskToggleEdit } from "./taskCheckbox";
import { setLineTaskDone } from "./embedTasks";
import { NO_LINE_TASKS, taskOfLine, type LineTasks } from "./taskLineBoxes";
import { t } from "./i18n";

// `- [ ]` / `- [x]` in the editor: the three characters of the box are drawn as
// a real checkbox, always — also while the caret is on the line (a box that
// turned back into `[ ]` under the caret would be the jump this editor avoids).
// The text is never changed and the line keeps its length: the box stands for
// exactly `[ ]`, so the arrow keys step over it and Backspace / Delete remove it
// as the three characters they are.
//
// A press flips the box through lib/taskCheckbox (the one place that flips a
// box; the preview uses it too): a one-character edit, undoable, saved like a
// typed one. Where the note is read-only a box is shown and does nothing.
//
// A task line (`- [ ] buy milk {task}`) whose task this editor knows
// (`lineTasks`: the note's task rows by the anchor of their line) is the TASK's
// box (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲):
// it shows the task's status, not the character in the text (two nodes merging
// the text may keep an old one), and a press writes the task itself, as the
// Tasks page does — the server then ticks the line in the text. A cancelled task
// shows and flips the written box, as before.
//
// Only what the preview draws as a box is drawn here: a box with nothing after
// it (`- [ ]`) is text, and a box in a code block is never one (the syntax
// tree has no TaskMarker there). While an IME is composing nothing is added,
// removed or replaced (lib/editorComposing); the boxes catch up when it ends.

/** The task of each task line of the note in this editor (lib/taskLineBoxes.ts lineTasksOf). Empty: every box is its text's. */
export const lineTasks = Facet.define<LineTasks, LineTasks>({ combine: (values) => values[values.length - 1] ?? NO_LINE_TASKS });

/** The task whose line holds `pos`, with the box it shows (lib/taskLineBoxes.ts, the preview's rule too). */
function taskOfLineAt(state: EditorState, pos: number): { taskId: string; checked: boolean } | null {
  const line = state.doc.lineAt(pos);
  return taskOfLine(editorAnchorsOf(state), state.facet(lineTasks), line.from, line.to);
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly taskId: string | null = null) { super(); }
  eq(other: CheckboxWidget) { return other.checked === this.checked && other.taskId === this.taskId; }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = "cm-task-box";
    el.setAttribute("role", "checkbox");
    el.setAttribute("aria-checked", String(this.checked));
    el.setAttribute("aria-label", this.checked ? t("Done") : t("Not done"));
    el.dataset.checked = String(this.checked);
    // The editor must not take a press on the box as a caret move or focus change.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", (e) => { e.preventDefault(); toggleBox(view, el, this); });
    return el;
  }
  ignoreEvent() { return true; }
}

function toggleBox(view: EditorView, el: HTMLElement, box: CheckboxWidget): void {
  if (view.state.readOnly || view.composing) return;
  // The task's box: the task is written (queued offline like any task write), not the text.
  if (box.taskId) { setLineTaskDone(box.taskId, !box.checked); return; }
  let pos: number;
  try { pos = view.posAtDOM(el); } catch { return; }
  const edit = taskToggleEdit(view.state.doc.toString(), view.state.doc.lineAt(pos).number - 1);
  if (edit) view.dispatch({ changes: edit, userEvent: "task.toggle" });
}

/** The boxes to draw in `from`..`to`: the `[ ]` / `[x]` of each task item that has text after it, checked as its task is (`taskId`) or as
 *  written. Pure over the view (tests read it). */
export function checkboxRanges(view: Pick<EditorView, "state">, from: number, to: number): Array<{ from: number; to: number; checked: boolean; taskId: string | null }> {
  const out: Array<{ from: number; to: number; checked: boolean; taskId: string | null }> = [];
  const doc = view.state.doc;
  syntaxTree(view.state).iterate({
    from, to,
    enter: (node) => {
      if (node.name !== "TaskMarker") return;
      if (node.to - node.from !== 3) return;
      const line = doc.lineAt(node.from);
      if (doc.sliceString(node.to, line.to).trim() === "") return;
      const task = taskOfLineAt(view.state, node.from);
      out.push({ from: node.from, to: node.to, checked: task ? task.checked : /x/i.test(doc.sliceString(node.from, node.to)), taskId: task?.taskId ?? null });
    },
  });
  return out;
}

/** Where the unticked drawn box (as written in the text) of line `lineFrom`..`lineTo` ends, or null: what the paragraph tools ask on every
 *  render to offer 「變成任務」. Reads the editor's own syntax tree (incremental), so a key in a long note costs that line, not a parse of
 *  the whole note; the conversion itself re-checks with the renderer's parser (MarkdownEditor `unconvertedTaskAt`). */
export function untickedBoxEnd(state: EditorState, lineFrom: number, lineTo: number): number | null {
  // Most lines have no `[ ]` at all: answered without the tree.
  if (!state.doc.sliceString(lineFrom, lineTo).includes("[ ]")) return null;
  return checkboxRanges({ state }, lineFrom, lineTo).find((r) => state.doc.sliceString(r.from + 1, r.from + 2) === " ")?.to ?? null;
}

function build(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (const r of checkboxRanges(view, from, to)) {
      ranges.push(Decoration.replace({ widget: new CheckboxWidget(r.checked, r.taskId) }).range(r.from, r.to));
    }
  }
  return Decoration.set(ranges, true);
}

const theme = EditorView.baseTheme({
  // Three characters wide, like the `[ ]` it stands for.
  ".cm-task-box": {
    display: "inline-block", width: "3ch", textAlign: "center", verticalAlign: "baseline",
    cursor: "pointer", WebkitTapHighlightColor: "transparent",
  },
  ".cm-task-box::before": {
    content: '""', display: "inline-block", boxSizing: "border-box", width: "1.05em", height: "1.05em",
    border: "1.5px solid var(--ac-muted)", borderRadius: "3px", verticalAlign: "-0.15em",
    background: "transparent", textAlign: "center", lineHeight: "1", fontSize: "0.9em", color: "var(--ac-accent-ink)",
  },
  ".cm-task-box[data-checked='true']::before": {
    content: '"✓"', background: "var(--ac-accent)", borderColor: "var(--ac-accent)",
  },
});

/** The drawn checkbox for the note editor. */
export const editorCheckboxes: Extension = [
  composingSafeDecorations(build, (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.decorations ?? Decoration.none),
    // the note's tasks changed, or the anchors were set: a task's box may show another status
    (u) => u.startState.facet(lineTasks) !== u.state.facet(lineTasks) || u.startState.field(editorAnchorsField, false) !== u.state.field(editorAnchorsField, false)),
  theme,
];
