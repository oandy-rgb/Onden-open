// Batch 2: the merges waiting in body_shadow_merges, each replayed once. A merge interrupted by a restart is taken up again, once; after that it is `error`.
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { log } from "../../logger.js";
import { compareMerge, type Waiting } from "./compare.js";

const PER_PASS = 20;

export async function replayWaitingMerges(limit = PER_PASS): Promise<void> {
  const waiting = (await sql<Waiting & { id: string }>`
    SELECT id, note_id, writer_key, base_hash, head_hash FROM body_shadow_merges WHERE outcome IS NULL ORDER BY id LIMIT ${limit}`.execute(db)).rows;
  for (const merge of waiting) {
    // counted before it is run, so a replay that takes the process down with it is not run for ever
    const taken = (await sql<{ attempts: number }>`
      UPDATE body_shadow_merges SET attempts = attempts + 1 WHERE id = ${merge.id} AND outcome IS NULL RETURNING attempts`.execute(db)).rows[0];
    if (!taken) continue;
    let result: Awaited<ReturnType<typeof compareMerge>> = { outcome: "error" };
    if (taken.attempts <= 2) {
      try {
        result = await compareMerge(merge);
      } catch (error) {
        // the message of an unexpected error can quote the text it was working on: only its kind is logged
        log.warn("body-shadow", "a merge could not be replayed", { mergeId: merge.id, error: error instanceof Error ? error.name : typeof error });
      }
    }
    await sql`
      UPDATE body_shadow_merges SET outcome = ${result.outcome}, source = ${result.source ?? null}, jia_hash = ${result.jiaHash ?? null}, yi_hash = ${result.yiHash ?? null},
             same = ${result.same ?? null}, same_block = ${result.sameBlock ?? null}, jia_unpaired = ${result.jiaUnpaired ?? null}, yi_unpaired = ${result.yiUnpaired ?? null}
       WHERE id = ${merge.id} AND outcome IS NULL`.execute(db);
  }
}
