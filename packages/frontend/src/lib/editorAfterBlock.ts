import { ChangeSet, EditorSelection, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { inFencedCode } from "./editorCompletion";

// 在某塊之後開新的一段: two places end up wanting "the next thing I type is a NEW paragraph, not a continuation
// of the block above":
//   - a tap under the last line, when the last block is not plain text (a task, list, quote, table, picture, embed,
//     code block): the empty line added there (a tap after plain text adds one too, like Enter) must not glue onto the block;
//   - Enter on an empty list / quote / task line, which leaves the block: the caret stays where the marker was.
// In markdown a line directly under a list item or quote line is a lazy continuation of it (the preview, and the
// published page, join it to the item), so the new line needs a blank line above it. This file owns that rule.
//
//   const gap = gapBeforeNewParagraph(doc, lineNumber);          // "" or "\n": what to put in front of the new line
//   openParagraphAtEnd(view);                                    // the tap
//   leaveMarkupStep(view);                                       // Enter on an empty list item, via lang-markdown

/** What must sit in front of a new paragraph that starts at the (empty) line `lineNumber`: one line break, so a blank line
 *  separates it from the block above, unless that line is already blank or there is none. */
export function gapBeforeNewParagraph(doc: Text, lineNumber: number): "" | "\n" {
  return lineNumber > 1 && /\S/.test(doc.line(lineNumber - 1).text) ? "\n" : "";
}

// A line that opens or belongs to something other than a plain paragraph: it starts with indentation, a heading, list,
// quote, fence, picture, embed, rule or HTML mark, or holds a table pipe. Judged by its first character, on purpose wide:
// a wrong "not plain" only costs one blank line, a wrong "plain" leaves the caret glued to a block.
const NOT_PLAIN = /^(\s|[#>|<`~![\-*+_]|\d+[.)])|\|/;

const isPlainParagraphLine = (text: string): boolean => /\S/.test(text) && !NOT_PLAIN.test(text);

/** A tap under the last line: the caret goes to a new empty line at the end of the document. After a plain paragraph that
 *  line is what Enter at its end makes (one line break); after a block that is not plain text it is its own paragraph (a
 *  blank line above it). A last line that is already empty only gets the caret, however many times it is tapped, so taps
 *  never pile up empty lines. One transaction, so one undo takes the added line back. A read-only editor only gets the caret: a
 *  dispatched change is not stopped by `readOnly`/`editable`, and would reach `onChange` as the reader's own edit. */
export function openParagraphAtEnd(view: EditorView): void {
  const doc = view.state.doc;
  const last = doc.line(doc.lines);
  const end = doc.length;
  const canEdit = !view.state.readOnly && view.state.facet(EditorView.editable);
  let insert = "";
  if (canEdit && !inFencedCode(doc.toString())) {
    if (/\S/.test(last.text)) insert = isPlainParagraphLine(last.text) ? "\n" : "\n\n";
    else if (doc.lines > 1 && !isPlainParagraphLine(doc.line(doc.lines - 1).text)) insert = gapBeforeNewParagraph(doc, doc.lines);
  }
  view.dispatch({
    changes: insert ? { from: end, insert } : undefined,
    selection: { anchor: end + insert.length },
    scrollIntoView: true,
    userEvent: insert ? "input" : "select.pointer",
  });
}

/** Enter on an empty list / numbered / quote line, by lang-markdown's own command, then the blank line it leaves out: when the
 *  command removes the marker and the caret stays on a now empty line right under the block, that line gets the gap so what is
 *  typed next is a new paragraph. Leaving only one level (a marker or `>` stays on the line) needs no gap. Same transaction
 *  as the command's own change. Returns whether the command handled the key. */
export function leaveMarkupStep(view: EditorView): boolean {
  const before = view.state;
  const origin = before.doc.lineAt(before.selection.main.head);
  let handled = false;
  const ran = insertNewlineContinueMarkup({
    state: before,
    dispatch: (tr) => {
      handled = true;
      const head = tr.newSelection.main.head;
      const line = tr.newDoc.lineAt(head);
      const left = tr.newDoc.lines === before.doc.lines && line.number === origin.number
        && /\S/.test(origin.text) && !/\S/.test(line.text);
      const gap = left ? gapBeforeNewParagraph(tr.newDoc, line.number) : "";
      if (!gap) { view.dispatch(tr); return; }
      const extra = ChangeSet.of({ from: line.from, insert: gap }, tr.newDoc.length);
      view.dispatch({
        changes: tr.changes.compose(extra),
        selection: EditorSelection.cursor(head + gap.length),
        scrollIntoView: true,
        userEvent: "input",
      });
    },
  });
  return ran && handled;
}
