// The notes changed on two devices without either seeing the other, as a person sees them (Settings › 資料與備份: listed only while there is one), and the
// person's choice of the version this device shows, which ends the conflict. Proposal: docs/architecture/proposals/own-node-transport-2026-11-22.md §4.2 item 4,
// §5.1 「有兩個版本」. The definition of a conflict and the write that ends it: spine/noteConflicts.ts.
//
// Contract:
//   listNoteConflicts(actor, ws)          → [{ note_id, title, parts }]   the live notes the actor may read that hold a conflict, by title
//   keepShownVersion(actor, ws, noteId)   → { kept }                      a person (never a token or a temporary session) who may write the note keeps the version
//                                                                         this device shows; one NODE_VERSION_CHOSEN event; kept 0: there was nothing to choose
//                                                                         (no event). Not found / not readable: 404 as any note; may not write it: 403.
// Example: await keepShownVersion(actor, ws, id); // the next AI write on that note is no longer refused with sync_unit_in_conflict
import { requirePerson } from "../spine/authority.js";
import { StatusError } from "../statusError.js";
import { mutate } from "../spine/mutate.js";
import type { NoteConflict, NoteConflictPart } from "@onden/contract";
import { conflictedNotes, keepShownVersions } from "../spine/noteConflicts.js";
import type { ActorCtx } from "../types.js";
import { readableTitles } from "./agentSessionMemory.js";

/** The readable live notes that hold two versions nobody has chosen between, by title (then id, so the order is stable). */
export async function listNoteConflicts(actor: ActorCtx, workspaceId: string): Promise<NoteConflict[]> {
  const conflicts = await conflictedNotes(workspaceId);
  // the read policy and the titles in one query (agentSessionMemory.ts readableTitles: readable live notes only)
  const titles = await readableTitles(actor, workspaceId, [...conflicts.keys()]);
  return [...titles]
    .map(([id, title]) => ({ note_id: id, title: title ?? "", parts: conflicts.get(id) ?? [] }))
    .sort((a, b) => a.title.localeCompare(b.title) || (a.note_id < b.note_id ? -1 : 1));
}

/** Nothing was left to choose when the lock was held: the transaction is rolled back, so no event records a choice that did nothing. Never leaves this file. */
class NothingToChoose extends StatusError {
  constructor() { super(409, "nothing left to choose"); }
}

/** The person keeps the version of `noteId` this device shows: every conflicted unit of the note is written again with it, as their write. Whether there is a
 *  conflict, and in which parts, is read under the workspace's write lock (inside apply), so the event says what was written; with nothing to choose there is
 *  no event (two requests at once, or an exchange that ended the conflict in between). */
export async function keepShownVersion(actor: ActorCtx, workspaceId: string, noteId: string): Promise<{ kept: number }> {
  requirePerson(actor, "choose between two versions of a note");
  // filled by apply; the event is written after apply (timing "after"), so it carries the parts apply found
  const payload: { parts?: NoteConflictPart[] } = {};
  try {
    return await mutate({
      actor, workspaceId,
      authority: { kind: "node", nodeId: noteId, op: "write_node" },
      timing: "after",
      event: { type: "NODE_VERSION_CHOSEN", targetType: "node", targetId: noteId, payload, txMeta: { ui_context: "sync.conflict.keep_shown" } },
      apply: async () => {
        const done = await keepShownVersions(workspaceId, noteId);
        if (done.kept === 0) throw new NothingToChoose();
        payload.parts = done.parts;
        return { kept: done.kept };
      },
    });
  } catch (error) {
    if (error instanceof NothingToChoose) return { kept: 0 };
    throw error;
  }
}
