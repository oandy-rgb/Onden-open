// Writing a line into a person's day note from the server (the focus record's
// 「寫進日記」). The app starts day notes itself (frontend lib/data/dayNotes.ts);
// the server only appends to the one that is there — or, while the 日記 module
// is on, starts it with the id the app would derive for (personal space, day)
// (@onden/markdown DAY_NOTE_NAMESPACE), so a device that opens the day later
// finds this note instead of making a second.
// A day whose note was deleted for good starts again under the same derived id:
// the product table no longer has the row, so the create succeeds and is the
// next generation of it (migration 262); two devices that reopen the day both
// start from the delete and make the same generation. Only a note in the trash
// (or renamed) keeps the id taken, and the day starts under a new one.
// The rescue list's 「放回 <那一天> 的日記」 (putBackIntoDayNote) writes through
// the same path.

import { DAY_NOTE_NAMESPACE, appendedBody, dayNoteIdName, isCalendarDay } from "@onden/markdown";
import { q, withSavepoint } from "../db.js";
import { uuidV5 } from "../utils.js";
import type { ActorCtx } from "../types.js";
import { createNote, isNoteIdTaken } from "./noteCreate.js";
import { readPref } from "./actorPrefs.js";
import { AuthorityError } from "../spine/authorityError.js";
import { ScopeError } from "../spine/toolScope.js";
import { canPlaceUnder } from "./nodePlacement.js";
import { updateNode } from "./nodeUpdate.js";
import { workspaceHasModule } from "./workspaceModules.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { SHOWN_MARKDOWN_OF_CONTENT_NODES } from "./shownBodySql.js"; // the text a note shows (services/shownBody.ts)
import { withEventTransaction } from "../spine/eventTransaction.js";

/** The note a day note this actor starts goes under: their 日記 setting
 *  (actor_prefs `dayNoteParent`, the same choice the app follows), when it is a
 *  live, visible content note of `spaceId` they may place a note under; else
 *  null (the space's top level). The same rule as the frontend's
 *  usableDayNoteParent — a parent in another space would put the day note where
 *  the app never looks for it. Every day note the server starts asks this. */
export async function newDayNoteParent(actor: ActorCtx, workspaceId: string, spaceId: string): Promise<string | null> {
  const parentId = await readPref(actor, "dayNoteParent");
  if (typeof parentId !== "string" || !parentId) return null;
  const usable = (await q(
    `SELECT 1 FROM content_nodes WHERE id::text = $1 AND workspace_id = $2 AND space_id = $3
        AND node_type = 'content' AND ${liveNodeSql()} AND NOT hidden`, [parentId, workspaceId, spaceId])).rowCount;
  if (!usable) return null;
  try {
    return (await canPlaceUnder(actor, workspaceId, parentId)) ? parentId : null;
  } catch (error) {
    // Readable but not writable for this actor: the day note goes to the top level, not a refusal.
    if (error instanceof AuthorityError || error instanceof ScopeError) return null;
    throw error;
  }
}

async function ownPersonalSpace(actor: ActorCtx, workspaceId: string): Promise<string | null> {
  return (await q<{ id: string }>(
    `SELECT id::text FROM spaces WHERE workspace_id = $1 AND owner_actor_id = $2 AND kind = 'personal' AND deleted_at IS NULL`,
    [workspaceId, actor.id])).rows[0]?.id ?? null;
}

/** Add `text` (one block) to the end of `date`'s note in the actor's personal
 *  space. Returns false when there is nowhere to write it: no personal space
 *  (an agent token), no day note and the 日記 module is off. Joins the caller's
 *  transaction; a refused write (the note became unwritable) throws as
 *  updateNode does. */
export async function appendToDayNote(actor: ActorCtx, workspaceId: string, date: string, text: string): Promise<boolean> {
  const space = await ownPersonalSpace(actor, workspaceId);
  if (!space) return false;
  // The same lookup as the app's findDayNode: a visible note whose title or slug is the date.
  const found = (await q<{ id: string; markdown: string }>(
    `SELECT id::text, ${SHOWN_MARKDOWN_OF_CONTENT_NODES} AS markdown FROM content_nodes
      WHERE workspace_id = $1 AND space_id = $2 AND ${liveNodeSql()} AND node_type = 'content' AND NOT hidden
        AND (title = $3 OR slug = $3)
      ORDER BY created_at, id LIMIT 1 FOR UPDATE`, [workspaceId, space, date])).rows[0];
  if (found) {
    await updateNode(workspaceId, found.id, { markdown: appendedBody(found.markdown, text) }, {
      actor, baseMarkdown: found.markdown,
      event: { uiContext: "focus.diary", cascadeLabel: "focus.diary.cascade", backupPrefix: "FOCUS_DIARY" },
    });
    return true;
  }
  if (!(await workspaceHasModule(workspaceId, "daily"))) return false;
  const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space, date));
  const parentId = await newDayNoteParent(actor, workspaceId, space);
  try {
    await withSavepoint(() => createNote({ actor, workspaceId, id, title: date, markdown: `${text}\n`, spaceId: space, parentId, event: { uiContext: "focus.diary" } }));
  } catch (error) {
    // That id is a note already (trashed, renamed): start this day's note under a new one.
    if (!isNoteIdTaken(error)) throw error;
    await createNote({ actor, workspaceId, title: date, markdown: `${text}\n`, spaceId: space, parentId, event: { uiContext: "focus.diary" } });
  }
  return true;
}

/** What 「放回 <那一天> 的日記」 did: `put_back` the lines are in the day's note; `not_a_day_note` `noteId` is not the day note of `date` in the actor's
 *  personal space (the action is only offered on such a row); `nowhere` there is no day note to write to and the 日記 module is off (appendToDayNote's false). */
type PutBackResult = "put_back" | "not_a_day_note" | "nowhere";

/** The rescue list's 「放回 <那一天> 的日記」 (proposal permanent-delete-redesign-2026-12-03.md §2.3, the owner's question 8 丙): one device deleted a day
 *  note for good while another, which had not heard of it, opened the same day and wrote in it. Those lines are on the rescue list of the dead generation
 *  (`noteId`, the derived id of that day); this puts `lines` (their text) back into the day's note: appended to the note of that day when it is open again, or
 *  starting it under the same derived id, which is the next generation of it (a person's local write, through createNote / updateNode and their checks). It does
 *  not set the rescued writes aside: the rescue list keeps them until its own set-aside (stored from batch 4 of the proposal) runs in the same transaction, as
 *  it does for 「存成新筆記」. One event transaction (joined when the caller has one).
 *  Example: await putBackIntoDayNote(actor, ws, { noteId, date: "2026-12-03", lines: "離線寫的一行\n" })  // "put_back" */
export async function putBackIntoDayNote(actor: ActorCtx, workspaceId: string, rescued: { noteId: string; date: string; lines: string }): Promise<PutBackResult> {
  return withEventTransaction(workspaceId, async () => {
    const space = await ownPersonalSpace(actor, workspaceId);
    if (!space || !isCalendarDay(rescued.date) || uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space, rescued.date)) !== rescued.noteId) return "not_a_day_note";
    return (await appendToDayNote(actor, workspaceId, rescued.date, rescued.lines.replace(/\n+$/, ""))) ? "put_back" : "nowhere";
  });
}
