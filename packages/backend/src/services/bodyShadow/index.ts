// The shadow mode of the Eg-walker route (docs/architecture/proposals/eg-walker-step2-2026-12-20.md, batches 1 and 2): beside the merge people see, the
// replay is run on this server's own merges and only compared. What callers need is these; everything else (what is checked, what a reason code
// means, how the two results are compared) is inside this folder.
//
//   noteSaveMerge(noteId, { writerKey, baseHash, headHash, conflict });   // inside the save, when it merged two writers' texts
//   await noteViewMerge(noteId, { heads, baseHash, headHash, shownHash, conflict });  // when the view of two heads is worked out (batch 3)
//   await runBodyShadow();                                                            // the background pass (server.ts)
//   console.log(await bodyShadowReport());                                            // node dist/admin.js shadow-report
//
// The promise: nothing here changes what a person sees, what a save stores or what is synced, and no text is kept. An error in recording a merge or a view, a lock
// waited for longer than 200 ms included, stays inside the record's function and the save (or the receive) goes on. What fails one there is what fails it at any of
// its statements: the statement cancelled (its timeout, a shutdown) or the connection lost.
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { log } from "../../logger.js";
import { checkEditLog } from "./checkLog.js";
import { replayWaitingMerges } from "./merges.js";

export { bodyShadowReport } from "./report.js";

/** Note, in the save's own transaction, that it merged: one statement (migration 322 body_shadow_record_merge, which keeps its own errors). The replay
 *  is done later. `writerKey` null: the merge left the note as it was, so there is no edit to replay; it is counted as such. */
export async function noteSaveMerge(noteId: string, merge: { writerKey: string | null; baseHash: string; headHash: string; conflict: boolean }): Promise<void> {
  await sql`SELECT body_shadow_record_merge(${noteId}::uuid, ${merge.writerKey}, ${merge.baseHash}, ${merge.headHash}, ${merge.conflict})`.execute(db);
}

/** Note, in the transaction that worked the view out (services/shownBody.ts), what two or more heads were shown as: one statement (migration 323
 *  body_shadow_record_heads, which keeps its own errors). `heads` name the writes by their stamp and their text's hash: a later save ends them. `baseHash` and `shownHash` null: the view did
 *  not merge them (they name no one base). */
export async function noteViewMerge(noteId: string, merge: { heads: ReadonlyArray<{ origin: string; seq: number; hash: string }>; baseHash: string | null; headHash: string; shownHash: string | null; conflict: boolean }): Promise<void> {
  // in one order: the same heads are the same row whatever order they came in
  const heads = merge.heads.map((h) => ({ o: h.origin, s: h.seq, h: h.hash })).sort((a, b) => (a.o < b.o ? -1 : a.o > b.o ? 1 : a.s - b.s || (a.h < b.h ? -1 : 1)));
  await sql`SELECT body_shadow_record_heads(${noteId}::uuid, ${JSON.stringify(heads)}::jsonb, ${merge.baseHash}, ${merge.headHash}, ${merge.conflict}, ${merge.shownHash})`.execute(db);
}

/** One background pass: some rows of the edit log checked, the waiting merges replayed. One step failing does not stop the other. */
export async function runBodyShadow(): Promise<void> {
  for (const [step, run] of [["edit check", checkEditLog], ["merge replay", replayWaitingMerges]] as const) {
    try {
      await run();
    } catch (error) {
      // only the kind: a database error can quote a row
      const { name, code } = (error ?? {}) as { name?: string; code?: string };
      log.warn("body-shadow", "a step of the pass stopped", { step, error: code ?? name ?? typeof error });
    }
  }
}
