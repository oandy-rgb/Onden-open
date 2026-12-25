// Joining again from an empty database (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.5 N9, and route B of §3.6): the one way back for a
// desktop that was removed, that was away too long (`bundle_gap`), or whose server was restored from a backup. The device's half; the centre needs nothing new
// (a new node id pairs like any new device, services/peerAdmission.ts).
//
//   leaveForRejoin       the owner chose 「重新加入」: write the list of this computer's notes beside its data folder, and ask the desktop's backend entry to set
//                        the whole database aside and start empty at its next start (packages/desktop/src/rejoin.mjs). The page then asks the shell to open
//                        Onden again; the empty database takes a new node id at its first write, and pairs and joins like a new computer.
//   listDifferences      after the join: the notes whose text before the clearing differs from what this computer holds now (changed, or not here at all)
//   differenceOf         one of them: the text kept from before and the text now, for the owner to read both
//   putBack              「放回這一份」: an ordinary write of the kept text, made against the text the owner was shown (`shownNow`): a later edit the owner did not
//                        see is never overwritten (updateNode refuses with a conflict, and the owner looks again)
//   finishDifferences    the owner looked through the list: it is not offered again (the kept list stays on disk, renamed)
//
// A NOTE PUT BACK THAT WAS NOT HERE gets a new note whose id is worked out from the kept note's id and the list's time (putBackIdOf), not a random one: the
// list compares against that id too, so the note is not offered again once it is back, and a second 「放回這一份」 (pressed again after the page was opened
// again, or after an answer was lost) finds it already made: the same success while it holds the kept text, never a second copy. Nothing extra is written beside the list.
//
// WHAT IS KEPT, AND WHERE (§3.5 step 1): the WHOLE database is set aside untouched by the backend entry before the backend starts (rejoin.mjs moves `pgdata` into
// `backups/`, where the desktop's own restore can bring it back). The list written here, `<userData>/rejoin/kept-<time>.json`, is only what the comparison reads:
// each live note's id, title and the text the owner sees of it (services/shownBody.ts), as the owner read them. It sits beside the database, which holds the
// same text, so it protects nothing less. Why not "only what was not sent yet": that cannot be told from `have` (§3.5, review 2 point 9).
// WHY THE DESKTOP'S ENTRY AND NOT THIS PROCESS SWAPS THE DATABASE: PGlite holds the folder open while the backend runs; the entry runs before it opens it.
// The request (`rejoin-asked.json`) is written last and durably. It clears nothing by itself: the shell turns it into the marker the entry obeys only once
// the window has closed, and drops it when the owner chose 「留下」 (rejoin.mjs settleRejoin). Stopped before that, this computer stays as it was.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { db, numberedSql } from "../dbKysely.js";
import { log } from "../logger.js";
import { requireOwnerPerson } from "../spine/authority.js";
import { CodedStatusError, type RefusalStatus } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { sha256Hex, uuidV5 } from "../utils.js";
import { createNote, isNoteIdTaken } from "./noteCreate.js";
import { updateNode } from "./nodeUpdate.js";
import { canReadRetainedNode, readableScopeSql } from "./readPolicy.js";
import { SHOWN_MARKDOWN_OF_N } from "./shownBodySql.js";
import { getWorkspaceId } from "./workspaceId.js";

class RejoinRefused extends CodedStatusError {}
const refuse = (status: RefusalStatus, code: string, message: string) => new RejoinRefused(status, code, message);
const OWNER_ONLY = "only the owner of this computer's notes joins it again";
const moved = () => refuse(409, "peer_difference_moved", "that note is on this computer now: look at both texts again");

/** The request the desktop shell settles (packages/desktop/src/rejoin.mjs REJOIN_ASKED: the same name). */
const REJOIN_ASKED = "rejoin-asked.json";
const KEPT_DIR = "rejoin";
const KEPT_PREFIX = "kept-";
const REVIEWED_SUFFIX = ".reviewed.json";

type KeptNote = { id: string; title: string; markdown: string };
type KeptList = { keptAt: string; notes: KeptNote[] };
/** One note of the list: `changed` (here with another text now) or `missing` (not here now: it never reached the server, or was deleted there). */
type Difference = { id: string; title: string; kind: "changed" | "missing" };

/** The desktop's data folder (packages/desktop/src/backendProcess.mjs sets it), or a refusal on any other backend: only the desktop app is cleared this way. */
function dataFolder(): string {
  const root = config.str("ONDEN_DESKTOP_DATA_DIR");
  if (!root) throw refuse(409, "peer_not_desktop", "only the desktop app joins again by clearing itself");
  return root;
}

/** Write `text` to `file` so that after a power cut it is either the whole new text or not there: a temporary file, flushed, then renamed. */
function keepOnDisk(file: string, text: string): void {
  // `flush`: Node flushes the file to disk before it returns. Only plain node:fs calls here: this file is in the browser version's bundle too, whose
  // file system (browser-shims/fs.mjs) has no file descriptors; the browser never reaches it (dataFolder refuses without the desktop's data folder)
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600, flush: true });
  renameSync(tmp, file);
}

/** The live notes `actor` reads (services/readPolicy.ts), each with its title and the text a person sees of it (services/shownBodySql.ts shownMarkdownSql: the
 *  stored body, or where two nodes each changed a note, the joined view, which is also what an edit starts from). Not shownBody.ts shownBodiesOf alone: that
 *  holds only the notes with two heads, and every other note would read as empty (kept empty before a clearing, put back empty). */
async function notesShown(actor: ActorCtx, workspaceId: string): Promise<KeptNote[]> {
  const params: unknown[] = [workspaceId];
  const scope = readableScopeSql(actor, "n", params);
  const rows = await numberedSql<{ id: string; title: string; markdown: string | null }>(
    `SELECT n.id::text AS id, n.title, ${SHOWN_MARKDOWN_OF_N} AS markdown FROM content_nodes n WHERE n.workspace_id = $1 AND ${scope} ORDER BY n.id::text`, params).execute(db);
  return rows.rows.map((r) => ({ id: r.id, title: r.title, markdown: r.markdown ?? "" }));
}

/**
 * POST /api/peer/hub/leave: keep this computer's notes and ask for an empty database at the next start (see the top). Only for a computer that is one of the
 * owner's devices (`peer_not_paired` otherwise). Answers where the list went (a name, for the log) and that Onden must open again; nothing is cleared until then.
 *   const { reopen } = await leaveForRejoin(owner);   // then the page asks the shell to open Onden again
 */
export async function leaveForRejoin(actor: ActorCtx): Promise<{ reopen: true; keptNotes: number }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const root = dataFolder();
  const hub = await db.selectFrom("sync_peers").select("id").where("peer_role", "=", "hub").executeTakeFirst();
  if (!hub) throw refuse(409, "peer_not_paired", "this computer is not one of your devices");
  const workspaceId = await getWorkspaceId();
  const notes = await notesShown(actor, workspaceId);
  const keptAt = new Date().toISOString();
  mkdirSync(join(root, KEPT_DIR), { recursive: true, mode: 0o700 });
  const file = `${KEPT_PREFIX}${keptAt.replace(/[-:.]/g, "")}.json`;
  keepOnDisk(join(root, KEPT_DIR, file), JSON.stringify({ keptAt, notes } satisfies KeptList));
  keepOnDisk(join(root, REJOIN_ASKED), JSON.stringify({ askedAt: keptAt, kept: file }));
  log.info("peer", "this computer will be cleared at its next start to join again", { keptNotes: notes.length });
  return { reopen: true, keptNotes: notes.length };
}

/** The newest kept list the owner has not looked through, or null. */
function newestKept(root: string): { file: string; list: KeptList } | null {
  let names: string[];
  try { names = readdirSync(join(root, KEPT_DIR)); } catch { return null; }
  const open = names.filter((n) => n.startsWith(KEPT_PREFIX) && n.endsWith(".json") && !n.endsWith(REVIEWED_SUFFIX)).sort().reverse();
  for (const file of open) {
    try {
      const list = JSON.parse(readFileSync(join(root, KEPT_DIR, file), "utf8")) as KeptList;
      if (Array.isArray(list.notes)) return { file, list };
    } catch { /* a list cut short is not offered */ }
  }
  return null;
}

/** The id a kept note that was not here is put back under (see the top): the same for the same list and note, on every try. */
const putBackIdOf = (keptAt: string, id: string): string => uuidV5(id, `rejoin-put-back:${keptAt}`);

/** Whether a kept note that was not here was put back already, live or in the trash (a note put back and then deleted stays put back). */
const putBackBefore = (actor: ActorCtx, keptAt: string, id: string): Promise<boolean> => canReadRetainedNode(actor, putBackIdOf(keptAt, id));

/** Where a kept note is on this computer now: under its own id, else under the id it was put back under (putBackIdOf), else null. */
function hereIdOf(keptAt: string, id: string, live: ReadonlyMap<string, unknown>): string | null {
  if (live.has(id)) return id;
  const putBackId = putBackIdOf(keptAt, id);
  return live.has(putBackId) ? putBackId : null;
}

/** Only after this computer joined again: before that, every note would differ. */
async function assertJoined(): Promise<void> {
  const hub = await db.selectFrom("sync_peers").select("joined_from").where("peer_role", "=", "hub").executeTakeFirst();
  if (!hub?.joined_from) throw refuse(409, "peer_not_joined", "this computer has not joined a server yet");
}

/**
 * GET /api/peer/hub/differences: the notes of the newest kept list whose text differs from what this computer holds now (§3.5 step 4), or null when there is
 * no list to look through (this computer was never cleared, or the owner finished it) or it has not joined yet. Changes nothing.
 *   const list = await listDifferences(owner);   // { keptAt: "2026-12-07T…", notes: [{ id, title: "讀書計畫", kind: "changed" }] }
 */
export async function listDifferences(actor: ActorCtx): Promise<{ keptAt: string; notes: Difference[] } | null> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const kept = newestKept(dataFolder());
  const hub = await db.selectFrom("sync_peers").select("joined_from").where("peer_role", "=", "hub").executeTakeFirst();
  if (!kept || !hub?.joined_from) return null;
  const workspaceId = await getWorkspaceId();
  const { keptAt } = kept.list;
  const now = new Map((await notesShown(actor, workspaceId)).map((n) => [n.id, sha256Hex(n.markdown)]));
  const notes: Difference[] = [];
  for (const note of kept.list.notes) {
    const hereId = hereIdOf(keptAt, note.id, now);
    if (hereId === null) {
      if (!(await putBackBefore(actor, keptAt, note.id))) notes.push({ id: note.id, title: note.title, kind: "missing" });
    } else if (now.get(hereId) !== sha256Hex(note.markdown)) notes.push({ id: note.id, title: note.title, kind: "changed" });
  }
  return { keptAt: kept.list.keptAt, notes };
}

/**
 * GET /api/peer/hub/differences/:id: one note of the list, both texts (`kept`: before the clearing; `now`: here now, null when the note is not here). The page
 * shows both and hands `now` back to putBack as what the owner saw. 404 `peer_difference_unknown` for a note not on the list.
 *   const { title, kept, now } = await differenceOf(owner, id)
 */
export async function differenceOf(actor: ActorCtx, id: string): Promise<{ title: string; kept: string; now: string | null }> {
  const { note, now } = await keptAndHere(actor, id);
  return { title: note.title, kept: note.markdown, now: now?.markdown ?? null };
}

/** One kept note and where it is on this computer now (hereIdOf), for differenceOf and putBack. */
async function keptAndHere(actor: ActorCtx, id: string): Promise<{ keptAt: string; note: KeptNote; now: KeptNote | null }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  await assertJoined();
  const kept = newestKept(dataFolder());
  const note = kept?.list.notes.find((n) => n.id === id);
  if (!kept || !note) throw refuse(404, "peer_difference_unknown", "that note is not on the list of notes that differ");
  const live = new Map((await notesShown(actor, await getWorkspaceId())).map((n) => [n.id, n]));
  const hereId = hereIdOf(kept.list.keptAt, id, live);
  return { keptAt: kept.list.keptAt, note, now: hereId === null ? null : live.get(hereId)! };
}

/**
 * POST /api/peer/hub/differences/:id/put-back: 「放回這一份」. A note that is here gets the kept text through the ordinary edit (services/nodeUpdate.ts updateNode),
 * merged against `shownNow`, the text the page showed as "now": an edit made since that the owner did not see is not overwritten (overlapping: refused with
 * updateNode's conflict, and the page shows both again). A note that is not here is written as a new note with the kept title and text, under putBackIdOf:
 * never a second copy. A press when the note here already holds the kept text (the first press's answer was lost) answers the same success and writes nothing;
 * a press after the note put back was changed again is refused (`peer_difference_moved`). Either way it is a write of the owner's, with its own history, and
 * syncs like any other.
 *   await putBack(owner, id, { shownNow: difference.now })   // { id }: the note that holds the kept text now
 */
export async function putBack(actor: ActorCtx, id: string, input: { shownNow: string | null }): Promise<{ id: string }> {
  const { keptAt, note, now } = await keptAndHere(actor, id);
  // what 「放回這一份」 promises is a state: the note here holds the kept text. Already so (a press again after its answer was lost, from a page that still shows
  // the text before it): the same success, and nothing is written
  if (now !== null && now.markdown === note.markdown) return { id: now.id };
  const workspaceId = await getWorkspaceId();
  if (now === null) {
    if (await putBackBefore(actor, keptAt, id)) throw moved();
    try {
      const made = await createNote({ actor, workspaceId, id: putBackIdOf(keptAt, id), title: note.title, markdown: note.markdown, event: { uiContext: "peer.rejoin.put_back" } });
      return { id: made.node.id };
    } catch (err) {
      // two tries at once: the one that lost finds the id taken
      if (isNoteIdTaken(err)) throw moved();
      throw err;
    }
  }
  if (input.shownNow === null) throw moved();
  await updateNode(workspaceId, now.id, { markdown: note.markdown }, { actor, baseMarkdown: input.shownNow, onConflict: "refuse" });
  return { id: now.id };
}

/** POST /api/peer/hub/differences/done: the owner looked through the list; it is not offered again. The file stays on disk, renamed (nothing is deleted).
 *    await finishDifferences(owner) */
export async function finishDifferences(actor: ActorCtx): Promise<{ done: true }> {
  await requireOwnerPerson(actor, "peer_owner_only", OWNER_ONLY);
  const root = dataFolder();
  const kept = newestKept(root);
  if (kept) renameSync(join(root, KEPT_DIR, kept.file), join(root, KEPT_DIR, kept.file.replace(/\.json$/, REVIEWED_SUFFIX)));
  return { done: true };
}
