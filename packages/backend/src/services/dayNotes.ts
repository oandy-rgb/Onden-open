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
// The rescue list's 「放回 <那一天> 的日記」 (services/noteRescues.ts
// putNoteRescueBackIntoDay) writes through the same path, and asks
// `dayOfOwnDayNote` which day a rescued note was.

import { DAY_NOTE_NAMESPACE, addDays, appendedBody, dayNoteIdName, isCalendarDay } from "@onden/markdown";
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

/** How far from its delete a day note's day is looked for, when nothing it kept names the day (dayOfOwnDayNote): 20 years each way. */
const DAY_SEARCH_DAYS = 20 * 366;

/** Which day a note with the id `noteId`, in the space `space`, is the day
 *  note of, in the actor's personal space: the day whose derived id (DAY_NOTE_NAMESPACE, the id the app
 *  and appendToDayNote start that day's note under) is `noteId`. The id names
 *  its day only through a hash, so the day is looked for: first among `hints`
 *  (what the note kept that may be its day: its title, its slug), then day by
 *  day outward from `around` (the day it was deleted), DAY_SEARCH_DAYS each
 *  way. null when none is (another space's note, a note that is no day's, no
 *  personal space). Only a name-derived id (UUID version 5) of a note in the
 *  personal space is looked for.
 *  Reads the personal space once; the returned function reads nothing, for a
 *  list of notes.
 *  Example: (await dayOfOwnDayNote(actor, ws))(id, { space, hints: ["2026-12-03"], around: "2026-12-05" })  // "2026-12-03" */
export async function dayOfOwnDayNote(actor: ActorCtx, workspaceId: string): Promise<(noteId: string, near: { space: string | null; hints: readonly (string | null)[]; around: string }) => string | null> {
  const space = await ownPersonalSpace(actor, workspaceId);
  return (noteId, { space: inSpace, hints, around }) => {
    if (!space || inSpace !== space || noteId[14] !== "5") return null;
    const is = (d: string) => uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space, d)) === noteId;
    const hinted = hints.find((d): d is string => !!d && isCalendarDay(d) && is(d));
    if (hinted) return hinted;
    for (let k = 0; k <= DAY_SEARCH_DAYS; k++) for (const d of k ? [addDays(around, -k), addDays(around, k)] : [around]) if (is(d)) return d;
    return null;
  };
}

/** What a write into a day note says it was, by who wrote it (the events of updateNode). */
const DAY_WRITES = {
  "focus.diary": { cascadeLabel: "focus.diary.cascade", backupPrefix: "FOCUS_DIARY" },
  "history.rescue.put_back": { cascadeLabel: "history.rescue.put_back.cascade", backupPrefix: "RESCUE_PUT_BACK" },
} as const;

/** Add `text` (one block) to the end of `date`'s note in the actor's personal
 *  space. Returns false when there is nowhere to write it: no personal space
 *  (an agent token), no day note and the 日記 module is off. Joins the caller's
 *  transaction; a refused write (the note became unwritable) throws as
 *  updateNode does. `uiContext`: what the write's event says the person did
 *  (the focus record's 「寫進日記」 by default). */
export async function appendToDayNote(actor: ActorCtx, workspaceId: string, date: string, text: string, uiContext: keyof typeof DAY_WRITES = "focus.diary"): Promise<boolean> {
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
      event: { uiContext, ...DAY_WRITES[uiContext] },
    });
    return true;
  }
  if (!(await workspaceHasModule(workspaceId, "daily"))) return false;
  const id = uuidV5(DAY_NOTE_NAMESPACE, dayNoteIdName(space, date));
  const parentId = await newDayNoteParent(actor, workspaceId, space);
  try {
    await withSavepoint(() => createNote({ actor, workspaceId, id, title: date, markdown: `${text}\n`, spaceId: space, parentId, event: { uiContext } }));
  } catch (error) {
    // That id is a note already (trashed, renamed): start this day's note under a new one.
    if (!isNoteIdTaken(error)) throw error;
    await createNote({ actor, workspaceId, title: date, markdown: `${text}\n`, spaceId: space, parentId, event: { uiContext } });
  }
  return true;
}
