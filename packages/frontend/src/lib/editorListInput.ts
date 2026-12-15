import { EditorState, type Extension } from "@codemirror/state";

// Typing a list marker where Enter has just continued one. Enter on `- a` leaves the caret after a fresh `- `; a
// person who still types their own `- ` (a habit, or an IME-less keyboard's muscle memory) would get `- - item`.
// The second marker is swallowed: when the space after it is typed, the line is the one marker again and the caret
// sits after it, ready for the item's text. A marker typed on a line that already has text, or one that differs from
// the continued one's kind (a number after a bullet starts a different list), is left alone.

const DUPLICATE_MARKER = /^(\s*)(?:([-*+]) ([-*+])|(\d+)([.)]) (\d+)\5)$/;

export const swallowDuplicateListMarker: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.type") || tr.isUserEvent("input.type.compose")) return tr;
  let at = -1;
  let count = 0;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    count++;
    if (fromA === toA && inserted.toString() === " ") at = fromA;
  });
  if (count !== 1 || at < 0 || tr.startState.selection.ranges.length !== 1) return tr;
  const line = tr.startState.doc.lineAt(at);
  // Only right after a list item: `- - -` typed on its own is a rule, and stays one.
  if (at !== line.to || line.number === 1 || !/^\s*(?:[-*+]|\d+[.)]) /.test(tr.startState.doc.line(line.number - 1).text)) return tr;
  const match = DUPLICATE_MARKER.exec(line.text);
  if (!match) return tr;
  // `- -` and `* *` are the same kind of marker; `- *` is not a duplicate of the continued one.
  if (match[2] !== undefined && match[2] !== match[3]) return tr;
  const keep = match[1]!.length + (match[2] !== undefined ? 2 : match[4]!.length + 2);
  return { changes: { from: line.from + keep, to: line.to, insert: "" }, selection: { anchor: line.from + keep }, userEvent: "input.type", scrollIntoView: true };
});
