import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { parsedTree } from "../../lib/editorSyntax";
import { mathMarkdown } from "../../lib/editorMathSyntax";

/** An editor state with the markdown grammar the editor uses (code and formulas parse as in the app). */
export function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [mathMarkdown] })] });
}

/** Parse a view's text up to `upto` (all of it by default) and hand the view that tree, so what it draws and what its
 *  state's syntaxTree() returns are the finished parse (lib/editorSyntax: parsing alone does not update the state). */
export function parseView(view: EditorView, upto = view.state.doc.length): void {
  parsedTree(view.state, upto, 5000);
  view.dispatch({});
}
