// 「寫點什麼…」 on a day: open that day's note to write in, starting it first when there is none
// (dayNotes.openDay, the single entry that makes a day note; lib/data/dayNotes.ts). The Journal page starts
// a day this way.

import { useState } from "react";
import { addToast, getSelectedId, subscribeSelectedId } from "../../lib/appStore";
import { focusEditorWhenOpen } from "../../lib/editorCaretStore";
import { dayNotes, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";

/** Once the person has left note `id` (the selection moved elsewhere) without writing anything, take back the empty page
 *  that 「寫點什麼…」 started (dayNotes.discardIfUntouched decides). Waits a tick after leaving so an edit sent as the
 *  editor closed has reached the local copy first. Lives outside React: the Journal screen is gone by then. */
function discardWhenLeft(id: string) {
  let entered = getSelectedId() === id;
  const stop = subscribeSelectedId((now) => {
    if (now === id) { entered = true; return; }
    if (!entered) return;
    stop();
    setTimeout(() => { void dayNotes.discardIfUntouched(id); }, 0);
  });
}

/** The caret goes to the end of the note's text so a touch device raises its keyboard without a second tap. */
const END = Number.MAX_SAFE_INTEGER;

/** `space`: whose diary (dayNotes.openDay); absent: the person's own day note. */
export function useWriteDay(existing: (date: string) => { id: string } | undefined, onOpenNode: (id: string) => void, space?: string) {
  const t = useT();
  const [starting, setStarting] = useState(false);
  async function writeDay(date: string) {
    const found = existing(date);
    if (found) { onOpenNode(found.id); focusEditorWhenOpen(found.id, END); return; }
    if (starting) return;
    setStarting(true);
    try {
      const opened = await dayNotes.openDay(date, { space });
      if (opened) {
        if (opened.created) addToast(t('"{title}" created', { title: opened.node.title }), "success");
        // Only a start the server has accepted: a day's id is the same on every device, so a delete queued behind a
        // queued start could take away another device's written page once both are sent.
        if (opened.created && opened.status === "accepted") discardWhenLeft(opened.node.id);
        onOpenNode(opened.node.id);
        focusEditorWhenOpen(opened.node.id, END);
      }
    } catch (error) {
      writeErrors.report(error, addToast);
    } finally {
      setStarting(false);
    }
  }
  return { writeDay, starting };
}
