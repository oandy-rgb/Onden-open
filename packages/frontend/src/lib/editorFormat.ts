// Formatting edits on a CodeMirror view: the selection toolbar, the mobile
// formatting bar and keyboard commands all write Markdown through these.
// Each one dispatches a single change and leaves focus to the caller.

import type { ChangeSpec, EditorState, Text, TransactionSpec } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { historyKeymap, redo } from "@codemirror/commands";
import type { EditorView, KeyBinding } from "@codemirror/view";
import { checklistLine } from "@onden/markdown";
import { FORMAT_KEYS } from "./formatKeys";

/** The one way a command the person caused (a key, a toolbar or menu button, a paste or drop) changes text at
 *  the caret: the transaction carries `scrollIntoView`, so CodeMirror brings the new caret into view with the
 *  margins of lib/editorKeyboard (above the on-screen keyboard and its bar), and a `userEvent`. Edits nobody
 *  asked for at the caret (external sync, restoring a scroll, setting the caret from code) do not use it. */
export function dispatchUserEdit(
  view: EditorView,
  spec: Pick<TransactionSpec, "changes" | "selection" | "annotations">,
  userEvent: "input" | "delete" = "input",
): void {
  view.dispatch({ ...spec, scrollIntoView: true, userEvent });
}

/** The inline marks the selection toolbars offer, in toolbar order. `label`
 *  is the button's (translated) name and the key in activeFormats. */
export const INLINE_WRAPS = [
  { label: "Bold", before: "**", after: "**" },
  { label: "Italic", before: "*", after: "*" },
  { label: "Strikethrough", before: "~~", after: "~~" },
  { label: "Underline", before: "<u>", after: "</u>" },
  { label: "Highlight", before: "<mark>", after: "</mark>" },
  { label: "Inline code", before: "`", after: "`" },
] as const;

/** CodeMirror's historyKeymap, plus Ctrl/Cmd+Shift+Z as redo: its own map binds that only on macOS, so on
 *  Windows and Linux the chord fell through to undo. Both editors spread this instead of historyKeymap. */
export const historyKeys: readonly KeyBinding[] = [
  { key: "Mod-Shift-z", run: redo, preventDefault: true },
  ...historyKeymap,
];

/** FORMAT_KEYS as CodeMirror bindings: each toggles its mark on the main
 *  selection through `apply` (toggleWrap plus whatever the editor does after
 *  a format edit — focus, closing its selection toolbar). */
export function formatKeyBindings(
  apply: (view: EditorView, from: number, to: number, before: string, after: string) => void,
): KeyBinding[] {
  return FORMAT_KEYS.map(({ key, label }) => {
    const mark = INLINE_WRAPS.find((w) => w.label === label)!;
    return { key, run: (view: EditorView) => {
      const { from, to } = view.state.selection.main;
      apply(view, from, to, mark.before, mark.after);
      return true;
    } };
  });
}

/** How [from, to) is wrapped in `before`/`after`: the selection includes the
 *  delimiters ("inside": "**bold**" selected), they sit just outside it
 *  ("outside": "bold" selected inside **bold**), or neither (null). A
 *  selection that merely starts and ends with the marks but holds a closing
 *  and then an opening mark ("**a** and **b**") is neither. */
/** Where `mark` stands in `text` as itself, not as part of a longer run of its
 *  character (`**` is not two italic `*`). */
function markAt(text: string, mark: string, from: number): number {
  for (let i = text.indexOf(mark, from); i !== -1; i = text.indexOf(mark, i + 1)) {
    if (text[i - 1] !== mark[0] && text[i + mark.length] !== mark[mark.length - 1]) return i;
  }
  return -1;
}

/** How many `before`/`after` pairs stand around [from, to), one right outside the other. */
function pairsAround(doc: Text, from: number, to: number, before: string, after: string): number {
  let pairs = 0;
  let left = from - before.length;
  let right = to + after.length;
  while (left >= 0 && right <= doc.length && doc.sliceString(left, left + before.length) === before && doc.sliceString(right - after.length, right) === after) {
    pairs++;
    left -= before.length;
    right += after.length;
  }
  return pairs;
}

function wrapState(doc: Text, from: number, to: number, before: string, after: string): "inside" | "outside" | null {
  const sel = doc.sliceString(from, to);
  // Nothing selected, or only the mark's own characters ("```" out of "``````"): no text says which marks belong together,
  // so the pairs outside are counted. Odd is on and even is off, and the second press always undoes the first.
  if (sel === before[0].repeat(sel.length)) return pairsAround(doc, from, to, before, after) % 2 === 1 ? "outside" : null;
  if (sel.startsWith(before) && sel.endsWith(after) && sel.length >= before.length + after.length) {
    // "**a** and **b**" starts and ends with the marks but is two spans, not one.
    const inner = sel.slice(before.length, sel.length - after.length);
    const close = markAt(inner, after, 0);
    if (close === -1 || markAt(inner, before, close + after.length) === -1) return "inside";
  }
  const outerFrom = from - before.length;
  const outerTo = to + after.length;
  if (outerFrom >= 0 && outerTo <= doc.length
    && doc.sliceString(outerFrom, from) === before && doc.sliceString(to, outerTo) === after
    && starRunHolds(doc, from, to, before)) return "outside";
  return null;
}

/** Whether the `*` marks just outside [from, to) hold `mark` ("*" or "**") as itself: "**x**" has no italic in it, "***x***"
 *  has both. Other marks are not read out of a run of their own character. */
function starRunHolds(doc: Text, from: number, to: number, mark: string): boolean {
  if (mark !== "*" && mark !== "**") return true;
  let left = 0;
  while (from - left - 1 >= 0 && doc.sliceString(from - left - 1, from - left) === "*") left++;
  let right = 0;
  while (to + right < doc.length && doc.sliceString(to + right, to + right + 1) === "*") right++;
  const run = Math.min(left, right);
  return mark === "**" ? run >= 2 : run === 1 || run === 3;
}

/** Wrap [from, to) in `before`/`after`, or unwrap it when it is already
 *  wrapped (see wrapState). The wrapped text stays selected. */
export function toggleWrap(view: EditorView, from: number, to: number, before: string, after: string): void {
  const doc = view.state.doc;
  const sel = doc.sliceString(from, to);
  const state = wrapState(doc, from, to, before, after);
  if (state === "inside") {
    const inner = sel.slice(before.length, sel.length - after.length);
    dispatchUserEdit(view, { changes: { from, to, insert: inner }, selection: { anchor: from, head: from + inner.length } });
    return;
  }
  if (state === "outside") {
    const outerFrom = from - before.length;
    dispatchUserEdit(view, { changes: { from: outerFrom, to: to + after.length, insert: sel }, selection: { anchor: outerFrom, head: outerFrom + sel.length } });
    return;
  }
  dispatchUserEdit(view, {
    changes: { from, to, insert: before + sel + after },
    selection: { anchor: from + before.length, head: to + before.length },
  });
}

const CLOSING_MARKS = /^(?:\*+|~~|`|<\/u>|<\/mark>)+$/;
/** The syntax nodes a closing format mark is (lang-markdown): `*`/`**`, `` ` ``, `~~`, and `</u>`/`</mark>` as inline HTML. */
const CLOSING_MARK_NODES: readonly string[] = ["EmphasisMark", "CodeMark", "StrikethroughMark", "HTMLTag"];
/** Code blocks: a `*` or a backquote there is code, never a format mark, and Enter breaks the line where the caret is. */
const CODE_BLOCK_NODES: readonly string[] = ["FencedCode", "CodeBlock"];

/** Whether [from, to) is nothing but closing format marks in the syntax tree, outside any code block. Text alone cannot
 *  tell (`2**`, `a * b *`, a backquote inside a fenced block look the same as a closing mark). */
function onlyFormatMarks(state: EditorState, from: number, to: number): boolean {
  // resolve, not resolveInner: inline HTML and fenced code carry parses of their own (`</u>` as an HTML close tag,
  // a block's code as its language), and the marks are nodes of the Markdown tree.
  const tree = syntaxTree(state);
  for (let node: ReturnType<typeof tree.resolve> | null = tree.resolve(from, -1); node; node = node.parent) {
    if (CODE_BLOCK_NODES.includes(node.name)) return false;
  }
  for (let at = from; at < to;) {
    const node = tree.resolve(at, 1);
    if (!CLOSING_MARK_NODES.includes(node.name) || node.from > at || node.to <= at) return false;
    at = node.to;
  }
  return true;
}

/** A format button pressed with nothing selected leaves the caret between the two marks (`**|**`). Enter there means
 *  "done with this word", so the caret first steps over the closing marks to the line's end and the line break goes
 *  after them, instead of carrying the closing marks to the next line. Only when the rest of the line is nothing
 *  but closing marks, the same mark was opened earlier on the line, and the syntax tree reads them as format marks
 *  (never inside a code block, never a lone `*` of plain text). */
export function stepOutOfClosingMark(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty || view.composing || view.state.readOnly) return false;
  const line = view.state.doc.lineAt(sel.head);
  const rest = line.text.slice(sel.head - line.from);
  const before = line.text.slice(0, sel.head - line.from);
  if (!rest || !CLOSING_MARKS.test(rest) || before.length === 0) return false;
  const opener = rest.startsWith("</") ? rest.replace("</", "<").replace(/>.*$/, ">") : rest[0]!;
  if (!before.includes(opener) || !onlyFormatMarks(view.state, sel.head, line.to)) return false;
  view.dispatch({ selection: { anchor: line.to } });
  return true;
}

/** The formats a press would undo for the selection [from, to): the inline
 *  marks wrapping it (INLINE_WRAPS labels), "Heading 1".."Heading 3" for the
 *  line the selection ends on (where toggleHeading acts), and "Quote" when
 *  every selected line is quoted (toggleLinePrefix then strips the "> "). */
export function activeFormats(doc: Text, from: number, to: number, head: number): Set<string> {
  const on = new Set<string>();
  for (const w of INLINE_WRAPS) if (wrapState(doc, from, to, w.before, w.after)) on.add(w.label);
  // Bold's "**" also reads as italic's "*": italic counts on its own or as
  // part of "***", not as half of a bold mark.
  if (on.has("Bold") && !wrapState(doc, from, to, "***", "***")) on.delete("Italic");
  const line = doc.lineAt(head).text;
  const heading = /^(#{1,6})\s/.exec(line);
  if (heading && heading[1].length <= 3) on.add(`Heading ${heading[1].length}`);
  if (everyLineHas(doc, from, to, "> ")) on.add("Quote");
  return on;
}

/** Make the caret's line a heading of `level`, replacing any heading marks. */
export function setHeading(view: EditorView, level: number): void {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const old = /^#{1,6}\s/.exec(line.text)?.[0].length ?? 0;
  dispatchMarks(view, { from: line.from, to: line.from + old, insert: "#".repeat(level) + " " });
}

/** Heading button press: the caret's line becomes a heading of `level`, or a
 *  plain paragraph when it already is one (the press undoes what
 *  activeFormats reports as "Heading N"). */
export function toggleHeading(view: EditorView, level: number): void {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const marks = /^(#{1,6})\s/.exec(line.text);
  if (marks && marks[1].length === level) {
    dispatchMarks(view, { from: line.from, to: line.from + marks[0].length, insert: "" });
    return;
  }
  setHeading(view, level);
}

/** The copy of `prefix` at the start of `text`, or null. A quote also matches
 *  ">" without the space; a numbered line matches any number ("2. "); a
 *  checklist matches a done task ("- [x] "); a task line does not count as a
 *  bullet ("- "), so pressing Bullet on a task adds a bullet instead of
 *  breaking it. */
function presentPrefix(text: string, prefix: string): string | null {
  if (prefix === "> ") return /^> ?/.exec(text)?.[0] ?? null;
  if (prefix === "1. ") return /^\d+\. /.exec(text)?.[0] ?? null;
  if (prefix === "- [ ] ") return checklistLine(text)?.prefix ?? null;
  if (prefix === "- " && checklistLine(text)) return null;
  return text.startsWith(prefix) ? prefix : null;
}

function everyLineHas(doc: Text, from: number, to: number, prefix: string): boolean {
  for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
    if (presentPrefix(doc.line(n).text, prefix) === null) return false;
  }
  return true;
}

/** Block button press ("> ", "- ", "1. ", "- [ ] "): remove `prefix` from
 *  every selected line when they all have it, otherwise add it to each. */
export function toggleLinePrefix(view: EditorView, prefix: string): void {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc;
  if (!everyLineHas(doc, from, to, prefix)) {
    prefixLines(view, prefix);
    return;
  }
  const changes: { from: number; to: number }[] = [];
  for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
    const line = doc.line(n);
    changes.push({ from: line.from, to: line.from + presentPrefix(line.text, prefix)!.length });
  }
  dispatchMarks(view, changes);
}

/** How far in a line that starts with a task box but no bullet ("[ ] x", "  [x] x") is indented, so the bullet
 *  can go in front of the box; null for any other line. A line counts when it would be a checklist item with a
 *  bullet in front, so what a box is stays checklistLine's (plainText.ts) to say. */
function bareBoxIndent(text: string): number | null {
  const bare = text.trimStart();
  return checklistLine(`- ${bare}`) ? text.length - bare.length : null;
}

/** Put `prefix` ("> ", "- ", "- [ ] ") in front of every selected line. For the checklist prefix a line that
 *  already starts with a box ("[ ] x", "[x] x") only gains the bullet ("- [ ] x"), and a line that is already
 *  a checklist item is left as is, so no line ever gets two boxes. */
export function prefixLines(view: EditorView, prefix: string): void {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc;
  const changes: { from: number; insert: string }[] = [];
  for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
    const line = doc.line(n);
    if (prefix === "- [ ] ") {
      if (checklistLine(line.text)) continue;
      const indent = bareBoxIndent(line.text);
      if (indent !== null) {
        changes.push({ from: line.from + indent, insert: "- " });
        continue;
      }
    }
    changes.push({ from: line.from, insert: prefix });
  }
  dispatchMarks(view, changes);
}

/** Every edit to a line's leading marks (heading "#", "> ", "- ", "1. ", "- [ ] ") goes through here. Only the marks
 *  change, so the selection keeps its place in the text — and a caret where a mark goes in (an empty line, the
 *  start of a line) moves past it, so what is typed next lands after "- " instead of before it. */
function dispatchMarks(view: EditorView, changes: ChangeSpec): void {
  const set = view.state.changes(changes);
  dispatchUserEdit(view, { changes: set, selection: view.state.selection.map(set, 1) });
}

/** Turn [from, to) into a Markdown link to `url`; the caret lands after it. */
export function insertLink(view: EditorView, from: number, to: number, url: string): void {
  const text = `[${view.state.doc.sliceString(from, to)}](${url})`;
  dispatchUserEdit(view, { changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
}

/** How many spaces Tab puts in front of a list line to make it a child of the item above: a bullet's content starts
 *  2 columns in, a number's at the width of "12. " (CommonMark reads less indent as a sibling). */
export function listIndentWidth(line: string): number {
  const numbered = /^\s*(\d+)[.)] /.exec(line);
  return numbered ? numbered[1].length + 2 : 2;
}
