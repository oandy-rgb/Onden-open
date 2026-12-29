import { useEffect, useRef, useState, type RefObject } from "react";
import type { MarkdownEditorHandle } from "./MarkdownEditor";
import { claimNoteBodyFocus, noteBodyFocusWaiting, onNoteBodyFocusRequest } from "../lib/cardTitleFocus";
import { reclaimFocus } from "../lib/titleFieldFocus";
import { holdFor } from "../lib/typingHold";

/** A note made with a title or a body already (the palette's 「建立筆記：…」, a template) is typed into at the end of its
 *  body: hands the editor the words held while it was being made (lib/typingHold) and the keyboard.
 *  `noteId`: the note shown, once it is there. `editing`: the editor (not the preview) is on screen. `edit`: show the
 *  editor: a note made to be typed into opens for editing, whatever the view was. */
export function useBodyTyping(editor: RefObject<MarkdownEditorHandle | null>, noteId: string | null | undefined, editing: boolean, edit: () => void): void {
  const shown = useRef({ noteId, editing });
  shown.current = { noteId, editing };
  // Claimed in an effect of a later render, so the editor already holds the note's text (today's note may have just
  // been stamped with a template while it was on screen).
  const [asked, setAsked] = useState(0);
  useEffect(() => onNoteBodyFocusRequest(() => setAsked((n) => n + 1)), []);
  const stopKeeping = useRef(() => {});
  useEffect(() => () => stopKeeping.current(), [noteId]);
  useEffect(() => {
    if (!noteId || !noteBodyFocusWaiting(noteId)) return;
    // Claimed once the editor is there: until then the hold keeps the keys.
    if (!editing) { edit(); return; }
    claimNoteBodyFocus(noteId);
    const shows = (id: string) => shown.current.editing && shown.current.noteId === id && !!editor.current;
    holdFor(noteId)?.take({
      shows,
      focus: () => editor.current!.focusEnd(),
      put: (words) => editor.current!.appendWords(words),
    }, () => {
      stopKeeping.current = reclaimFocus(() => { if (shows(noteId)) editor.current!.focusEnd(); });
    });
  }, [editor, noteId, editing, edit, asked]);
}
