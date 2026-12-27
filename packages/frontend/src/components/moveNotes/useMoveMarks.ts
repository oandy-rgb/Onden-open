import { useEffect, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { moveMarks, setMoveMarks } from "../../lib/editorMoveMarks";
import { useUnreadMoveNotes } from "../../lib/moveNotesSeen";
import { openMoveNotes } from "./openStore";

/** The marks beside the paragraphs a merge placed otherwise, for the editor showing `noteId`. The extension is one for the editor's life; the marks follow the
 *  note shown and what the person has read. Called after the effect that creates the view: its own effect needs one.
 *  Example: `const marks = useMoveMarks(viewRef, noteId)`; extensions: `[marks]`. */
export function useMoveMarks(viewRef: RefObject<EditorView | null>, noteId: string | undefined): Extension {
  const shown = useRef(noteId);
  useEffect(() => { shown.current = noteId; }, [noteId]);
  const [extension] = useState(() => moveMarks(() => openMoveNotes(shown.current ?? null)));
  const unread = useUnreadMoveNotes(noteId);
  const drawn = useRef(false);
  useEffect(() => {
    if (unread.length === 0 && !drawn.current) return; // nothing to draw and nothing drawn: no transaction
    drawn.current = unread.length > 0;
    viewRef.current?.dispatch({ effects: setMoveMarks.of(unread.map((n) => n.preview)) });
  }, [viewRef, unread]);
  return extension;
}
