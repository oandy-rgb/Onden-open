// Reading the editor's syntax tree further than CodeMirror has parsed so far.
//
// A new state parses only its first ~20 ms of text; the view parses the rest in
// the background. `ensureSyntaxTree(state, upto, timeout)` parses further and
// RETURNS the longer tree, but `syntaxTree(state)` keeps returning the tree the
// state was created with. Code that calls the first and then reads the second
// sees half a tree in a long note (or in a short one on a busy machine). These
// two functions are the only way the editor code asks for "the tree up to here".

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/** CodeMirror's syntax tree (the type @lezer/common exports; not a direct dependency here). */
export type SyntaxTree = ReturnType<typeof syntaxTree>;

/** The syntax tree parsed up to at least `upto` if that takes under `timeout` ms;
 *  otherwise as far as the state has got (an unparsed tail just has no nodes yet). */
export function parsedTree(state: EditorState, upto: number, timeout: number): SyntaxTree {
  return ensureSyntaxTree(state, upto, timeout) ?? syntaxTree(state);
}

/** The same document in a state whose own tree (what `syntaxTree`, `foldable` and
 *  other CodeMirror helpers read) reaches at least `upto`, for callers that hand
 *  the state on to such helpers. `state` itself when its tree already does; the
 *  result's positions are the same as `state`'s, so effects computed from it can be
 *  dispatched to the view that holds `state`.
 *  This relies on CodeMirror carrying the parse context over to the next state:
 *  ensureSyntaxTree advances the context `state` shares, and the empty update's
 *  language field sees that its context's tree is newer than its own and takes it
 *  (@codemirror/language LanguageState.apply). editorSyntax.test.ts pins this. */
export function parsedState(state: EditorState, upto: number, timeout: number): EditorState {
  const tree = ensureSyntaxTree(state, upto, timeout);
  return tree && tree !== syntaxTree(state) ? state.update({}).state : state;
}
