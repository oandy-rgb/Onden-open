import { EditorView, ViewUpdate } from "@codemirror/view";

// After the first character of a line is typed the editor redraws that line, and the browser's selection can be left on
// the line element beside the new text (`line, 1`), a spot CodeMirror judges equal to "after the text" and so leaves
// alone. Safari reported typing `檢內文巡` for `巡檢內文`: the next character arrives before the selectionchange has
// been handled and goes in at the other end of the line. The caret is therefore put inside the text, where it means one
// place only.
//
// Only that one state is touched: a line holding one typed character, the selection on the line element right after its
// only child. Nothing wider is safe: the element spot also turns up further along a line (after bold or a list marker),
// and a script write there in Chromium's Android code path (Pixel 5 emulation) reorders the characters typed next. A
// range selection (whose handles a script write hides on Android), a pointer or arrow-key move and an IME's composition
// are left as the browser made them.

/** Where the caret belongs when the browser left it beside a line's first character; null in every other state. */
function strandedCaretPlace(view: EditorView): { node: Node; offset: number } | null {
  if (!view.hasFocus || view.composing || view.compositionStarted) return null;
  const range = view.state.selection.main;
  if (!range.empty) return null;
  const line = view.state.doc.lineAt(range.head);
  if (range.head !== line.to || [...line.text].length !== 1) return null;
  const selection = (view.root as Document).getSelection();
  const spot = selection?.anchorNode;
  if (!selection?.isCollapsed || !spot || !view.contentDOM.contains(spot)) return null;
  if (spot.nodeType === Node.TEXT_NODE || spot.childNodes.length !== 1 || selection.anchorOffset !== 1) return null;
  const place = view.domAtPos(range.head);
  if (place.node.nodeType !== Node.TEXT_NODE || place.offset !== line.length || !spot.contains(place.node)) return null;
  return place;
}

export const caretInText = EditorView.updateListener.of((update: ViewUpdate) => {
  if (!update.docChanged) return;
  const place = strandedCaretPlace(update.view);
  if (place) (update.view.root as Document).getSelection()!.collapse(place.node, place.offset);
});
