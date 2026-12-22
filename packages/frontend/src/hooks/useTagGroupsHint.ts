import { useCallback, useRef, useState, type RefObject } from "react";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { popupBlockedAt } from "../lib/editorCompletion";
import { composingEnded, composingField } from "../lib/editorComposing";
import { docString } from "../lib/editorDocText";
import { caretPoint, type CaretPoint } from "../lib/popoverPoint";
import { tagGroupsHintAt, type TagGroupsHint as Found } from "../lib/tagGroupsHint";

/** The editor's note for a line ending in several `{…}`: `track` is told every view update; `hint` is what
 *  to show, with `apply` and `close` for it. It only reads the view until the person presses the button, and that writes text, never the
 *  selection (a script write of it hides Android's selection handles). */
export function useTagGroupsHint(viewRef: RefObject<EditorView | null>, readOnly: boolean) {
  const [hint, setHint] = useState<(Found & { at: CaretPoint }) | null>(null);
  const live = useRef({ hint, readOnly });
  live.current = { hint, readOnly };
  // Closed once: the same groups are not pointed at again while this editor is open.
  const closed = useRef(new Set<string>());

  /** `theirs`: the change came from this person, not a sync or another person in the room. */
  const track = useCallback((update: ViewUpdate, theirs: boolean) => {
    const composing = update.view.composing || update.state.field(composingField, false) === true;
    if (!theirs || composing || live.current.readOnly) {
      if (update.docChanged || composing) setHint(null);
      return;
    }
    if (!update.docChanged && !update.selectionSet && !composingEnded(update)) return;
    const sel = update.state.selection.main;
    const found = sel.empty
      ? tagGroupsHintAt(docString(update.state.doc), sel.head, (pos) => popupBlockedAt(update.state, pos))
      : null;
    const at = found && !closed.current.has(found.written) ? caretPoint(update.view, found.to) : null;
    setHint(found && at ? { ...found, at } : null);
  }, []);

  const apply = useCallback(() => {
    const view = viewRef.current;
    const found = live.current.hint;
    setHint(null);
    if (!view || !found || view.state.doc.sliceString(found.from, found.to) !== found.written) return;
    view.dispatch({ changes: { from: found.from, to: found.to, insert: found.merged }, userEvent: "input.complete" });
  }, [viewRef]);

  const close = useCallback(() => {
    const found = live.current.hint;
    if (found) closed.current.add(found.written);
    setHint(null);
  }, []);

  return { hint: readOnly ? null : hint, track, apply, close };
}
