import { useEffect, useRef, type RefObject } from "react";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { onDocument } from "../lib/globalEvents";
import { useLocalHostOpening } from "../lib/localOnlyStatus";
import { activeElement } from "../lib/documentAccess";

/**
 * A click on a note's text while it is read-only only because the backend in this browser is still opening
 * (lib/localOnlyStatus.ts setLocalHostOpening) is kept: the editor takes focus, with the caret where the click was, as soon
 * as it can be edited. Without this the click did nothing (a non-editable box cannot take focus) and what was typed
 * afterwards went nowhere. Dropped when something else is clicked or focused meanwhile, when the editor shows another
 * note, and when the note turns out not to be editable by this person. A phone may keep its keyboard closed: a browser
 * only opens it from a touch.
 *
 * `readOnly` is the editor's own; call after the effect that applies it to the view, so the view can take focus here.
 */
export function useFocusOnceEditable(viewRef: RefObject<EditorView | null>, readOnly: boolean, noteKey: string | undefined): void {
  const opening = useLocalHostOpening();
  const wanted = useRef(false);

  useEffect(() => { wanted.current = false; }, [noteKey]);

  useEffect(() => {
    if (!opening) return;
    return onDocument("click", (event) => {
      const view = viewRef.current;
      const target = event.target instanceof Element ? event.target : null;
      wanted.current = !!view && !!target && view.contentDOM.contains(target) && !target.closest("a[href], button, input");
      // A mouse has already put the caret there; a touch on text that cannot be edited has not. The selection moves with
      // the text if it changes while waiting, which screen coordinates would not.
      if (!wanted.current || !view!.state.selection.main.empty) return;
      const at = view!.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      view!.dispatch({ selection: EditorSelection.cursor(at), userEvent: "select.pointer" });
    }, true);
  }, [opening, viewRef]);

  useEffect(() => {
    if (opening || !wanted.current) return;
    wanted.current = false;
    const view = viewRef.current;
    if (!view || readOnly) return;
    const focused = activeElement();
    if (focused && focused !== view.dom.ownerDocument.body && !view.dom.contains(focused)) return;
    view.focus();
  }, [opening, readOnly, viewRef]);
}
