// The question before a change to a note would put its handwritten pages on the public site (owner 2026-12-23): a change to
// its tabs, or deleting a page of a PDF. What may be public and what the site can draw of it are @onden/markdown's answers
// (noteHandwriting, siteShowsHandwriting), asked for the note before and after the change; whether the site takes the note
// along is the server's (GET /api/site/carries). Loaded only when such a change is made.

import { NOTE_HANDWRITING_ATTRS } from "@onden/markdown/contract";
import { noteHandwriting, siteShowsHandwriting, type NoteHandwritingSource } from "@onden/markdown/ink";
import { getBoardMembershipRows, getNode } from "./appStore";
import { reads } from "./data";
import { t } from "./i18n";
import { holdsCards } from "./whiteboardNote";

type PublicWarning = { message: string; moveLabel: string };

/** What a change says about the note: its tab records and, for a page deletion, its page list. The rest is as stored. */
type NoteAt = Pick<NoteHandwritingSource, "views" | "note_pages">;

/** What to ask before the note goes from `before` to `after`, or null when the change makes no handwriting public. When the
 *  server can't be asked, or this device can't tell whether the pages are empty, it asks. */
export async function handwritingGoesPublic(nodeId: string, before: NoteAt, after: NoteAt): Promise<PublicWarning | null> {
  const stored = await reads.notes.attributeValues(nodeId, [...NOTE_HANDWRITING_ATTRS, "page_text", "page_stickers"] as const);
  const note = { ...stored, board: holdsCards(getNode(nodeId), getBoardMembershipRows(), nodeId) };
  if (noteHandwriting({ ...note, ...before }) !== null) return null;
  const drawing = noteHandwriting({ ...note, ...after });
  if (drawing === null) return null;
  let unread = false;
  if (!siteShowsHandwriting(drawing, stored.page_text, stored.page_stickers)) {
    // Strokes are not in the bootstrap: 「nothing drawn」 counts only when the server itself says so.
    const held = await reads.notes.listedInk(nodeId);
    const theirs = held && noteHandwriting({ ...note, note_ink: held.ink, ...after });
    if (theirs && !siteShowsHandwriting(theirs, stored.page_text, stored.page_stickers)) return null;
    unread = !held;
  }
  // The words live with this module, not the boot JS the tab row is in.
  const ask = (message: string): PublicWarning => ({ message, moveLabel: t("Move") });
  const cantCheck = () => ask(t("This can make the handwritten pages public: if this note is on the public site, visitors will see them after the next publish. Can't check right now."));
  try {
    if (!(await reads.modules.website.noteSiteCarries(nodeId)).carries) return null;
  } catch {
    return cantCheck();
  }
  return unread ? cantCheck() : ask(t("This makes the handwritten pages public: visitors of the site will see them after the next publish."));
}
