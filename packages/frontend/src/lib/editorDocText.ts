import type { Text } from "@codemirror/state";
import { registerModuleState } from "./moduleState";

// The editor's document as one string, made once per version of it. Several readers want the whole text on the same key
// (the draft the host saves, the hashtag hint, the paragraph tools, the check that a new `value` is not the text already
// shown); each `doc.toString()` built its own copy, and on a 600k-character note those copies (1.2 MB each) were most of
// a key's time and of the garbage behind it (issue #2391). A document version is immutable, so its string never changes;
// the cache holds it only as long as the version itself is held.
let strings = new WeakMap<Text, string>();
// The strings are notes' text: they go with the workspace.
registerModuleState({ name: "editorDocText", scope: "workspace", clear: () => { strings = new WeakMap(); } });

/** `doc.toString()`, the same string for every caller of the same document version. */
export function docString(doc: Text): string {
  let text = strings.get(doc);
  if (text === undefined) { text = doc.toString(); strings.set(doc, text); }
  return text;
}
