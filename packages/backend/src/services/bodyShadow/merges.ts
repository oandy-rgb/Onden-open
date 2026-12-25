// Batch 2: the merges waiting in body_shadow_merges, each worked out again once. A merge interrupted (a restart, a passing database error: attempt.ts) is taken
// up again, once; after that it is `error`.
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { attempted } from "./attempt.js";
import { compareMerge, type Waiting } from "./compare.js";
import { PARAGRAPH_ROW } from "./report.js";

const PER_PASS = 20;

export async function replayWaitingMerges(): Promise<void> {
  const waiting = (await sql<Waiting & { id: string }>`
    SELECT m.id, m.note_id, m.writer_key, m.base_hash, m.head_hash, m.heads, m.jia_hash FROM body_shadow_merges m WHERE m.outcome IS NULL
       -- a view's heads wait while a bundle is still coming in (in segments the versions and their edits follow every row, stampedInbox.ts)
       AND (m.heads IS NULL OR NOT EXISTS (SELECT 1 FROM content_nodes n JOIN sync_inbox i ON i.workspace_id = n.workspace_id AND i.kind = 'header' WHERE n.id = m.note_id))
     ORDER BY m.id LIMIT ${PER_PASS}`.execute(db)).rows;
  for (const merge of waiting) {
    // counted before it is run, so a replay that takes the process down with it is not run for ever
    const taken = (await sql<{ attempts: number }>`
      UPDATE body_shadow_merges SET attempts = attempts + 1 WHERE id = ${merge.id} AND outcome IS NULL RETURNING attempts`.execute(db)).rows[0];
    if (!taken) continue;
    const result = await attempted<Awaited<ReturnType<typeof compareMerge>> | { outcome: "error" }>(taken.attempts, () => compareMerge(merge), { outcome: "error" }, { mergeId: merge.id });
    const found: Partial<Awaited<ReturnType<typeof compareMerge>>> = result.outcome === "error" ? {} : result;
    await sql`
      UPDATE body_shadow_merges SET outcome = ${result.outcome}, source = ${PARAGRAPH_ROW}, jia_hash = COALESCE(${found.jiaHash ?? null}, jia_hash), yi_hash = ${found.yiHash ?? null},
             same = ${found.same ?? null}, same_block = ${found.sameBlock ?? null}, jia_unpaired = ${found.jiaUnpaired ?? null}, yi_unpaired = ${found.yiUnpaired ?? null}
       WHERE id = ${merge.id} AND outcome IS NULL`.execute(db);
  }
}
