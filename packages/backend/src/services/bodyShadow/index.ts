// The shadow mode of the Eg-walker route (docs/architecture/proposals/eg-walker-step2-2026-12-20.md, batches 1 and 2): beside the merge people see, the
// replay is run on this server's own saves and only compared. What callers need is these three; everything else (what is checked, what a reason code
// means, how the two results are compared) is inside this folder.
//
//   noteSaveMerge(noteId, { writerKey, baseHash, headHash, conflict });   // inside the save, when it merged two writers' texts
//   await runBodyShadow();                                                            // the background pass (server.ts)
//   console.log(await bodyShadowReport());                                            // node dist/admin.js shadow-report
//
// The promise: nothing here changes what a person sees, what a save stores or what is synced, and no text is kept. An error in recording a merge, a lock
// waited for longer than 200 ms included, stays inside the record's function and the save goes on. What fails a save there is what fails it at any of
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
