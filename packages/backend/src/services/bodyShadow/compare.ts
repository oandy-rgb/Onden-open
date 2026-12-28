// One merge, worked out again as it would come out with the paragraph merge switched on, and set beside what people see. Read only. 甲 is what they see,
// 乙 is services/noteMerge's answer with the switches on (the same code the switch turns on):
//   a save's merge     over the text the writer started from, the text it sent and the text the server held; 甲 is the version stored;
//   the view of heads  over the base the heads name, or the version the edit log traces them back to; 甲 is the view (batch 3).
//
// The `outcome` of a row (`not_saved` is set when it is recorded, `error` by the caller):
//   computed        甲 and 乙 are both there and compared
//   not_merged      (heads only) 乙 merged them, the view did not (no one base: `needs-decision`): what the switch would add
//   asked_whole     the paragraph merge cannot answer (a move it cannot carry, a paragraph that would be held twice): 乙 asks about the whole text
//   bases_conflict  (heads) the sides come from two versions that cannot be merged into the one they share
//   parent_latest   (saves) the writer's edit is on another text than the one it started from, so what it sent cannot be read back
//   chain_broken    a text needed is not held here, or (heads) the sides cannot be traced to one version through edits this node holds
//   merged_on_path  (heads) a version on the way is one the server merged: its row names one of its two parents
//   parent_guessed  (heads) an edit on the way found its parent by its text, and an earlier version holds the same text
//   edit_unsound    (saves) the writer's edit does not give the text it says
//   too_large       (heads) over the replay's budget
import { sql } from "kysely";
import { fenceScanner } from "@onden/markdown";
import { db } from "../../dbKysely.js";
import { applyBodyEditOps } from "../../spine/bodyEditOps.js";
import { sha256Hex } from "../../utils.js";
import { doubt, editsBack, versionText, type Edit } from "../bodyLineage.js";
import { mergeHeadsByParagraphs, mergeSavedTextByParagraphs } from "../noteMerge/index.js";
import type { BodyMerge } from "../eventLog/index.js";

/** A row of body_shadow_merges; `heads` null: a save's merge. */
export type Waiting = {
  note_id: string; writer_key: string | null; base_hash: string; head_hash: string;
  heads: Array<{ o: string; s: number; h: string }> | null; jia_hash: string | null;
};
type Outcome = "computed" | "not_merged" | "asked_whole" | "bases_conflict" | "parent_latest" | "chain_broken" | "merged_on_path" | "parent_guessed" | "edit_unsound" | "too_large";
/** `sameBlock`: 乙 found a paragraph both sides changed (its conflict). */
export type Compared = {
  outcome: Outcome; jiaHash?: string; yiHash?: string; same?: boolean | null; sameBlock?: boolean | null; jiaUnpaired?: boolean | null; yiUnpaired?: boolean | null;
};

export async function compareMerge(merge: Waiting): Promise<Compared> {
  return merge.heads === null ? compareSave(merge) : compareHeads(merge);
}

async function textOfHash(hash: string): Promise<string | null> {
  return (await sql<{ text: string }>`SELECT content AS text FROM blobs WHERE hash = ${hash}`.execute(db)).rows[0]?.text ?? null;
}

async function compareSave(merge: Waiting): Promise<Compared> {
  const { note_id: noteId, writer_key: writerKey } = merge;
  const writer: Edit | undefined = writerKey === null ? undefined : (await editsBack(noteId, writerKey, "", 0))[0];
  if (!writer) return { outcome: "chain_broken" };
  const parent = await versionText(noteId, writer.parent);
  if (!parent || parent.hash !== merge.base_hash) return { outcome: doubt(writer) === "parent_latest" ? "parent_latest" : "chain_broken" };
  const stored = await versionText(noteId, writerKey!);
  const held = await textOfHash(merge.head_hash);
  if (!stored || held === null) return { outcome: "chain_broken" };
  const sent = applyBodyEditOps(parent.text, writer.ops);
  if (sent === null || (writer.lands === "exact" && sha256Hex(sent) !== stored.hash)) return { outcome: "edit_unsound" };
  const merged = mergeSavedTextByParagraphs(parent.text, sent, held, undefined);
  return compared(merged.path === "whole" ? "asked_whole" : "computed", merged, [sent, held], stored);
}

/** The clock of the write that made a head, from the version it made (its key names the write). */
async function headStamp(noteId: string, head: { o: string; s: number; h: string }): Promise<{ wall: number; counter: number; origin: string; seq: number } | null> {
  const row = (await sql<{ wall: string | null; counter: number | null }>`
    SELECT clock_wall AS wall, clock_counter AS counter FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND content_hash = ${head.h}
       AND kind <> 'set_aside' AND starts_with(version_key, ${`s:${head.o}:${head.s}:`}) ORDER BY ordinal DESC, version_key LIMIT 1`.execute(db)).rows[0];
  return row ? { wall: Number(row.wall ?? 0), counter: row.counter ?? 0, origin: head.o, seq: head.s } : null;
}

async function compareHeads({ note_id: noteId, heads, base_hash: baseHash, jia_hash: jiaHash }: Waiting): Promise<Compared> {
  const sides = [];
  for (const head of heads!) {
    const stamp = await headStamp(noteId, head);
    const text = await textOfHash(head.h);
    if (!stamp || text === null) return { outcome: "chain_broken" };
    sides.push({ stamp, text });
  }
  // the shadow compares the paragraph rule as it will run once switched on, moves included, whatever this build runs
  const answer = await mergeHeadsByParagraphs(noteId, sides, baseHash ? await textOfHash(baseHash) : null);
  if ("reason" in answer) return { outcome: answer.reason };
  const inputs = sides.map((s) => s.text);
  const whole = answer.path === "whole";
  if (jiaHash === null) return compared(whole ? "asked_whole" : "not_merged", answer.merge, inputs, null);
  // 甲 is the view's text, hashed when it was worked out; the text itself may since have been cleaned up
  return compared(whole ? "asked_whole" : "computed", answer.merge, inputs, { hash: jiaHash, text: await textOfHash(jiaHash) });
}

/** The one place 乙 is set beside 甲, for both kinds of merge; `inputs` are the writers' texts, `jia` null when people got no merged text. */
function compared(outcome: Outcome, yi: BodyMerge, inputs: readonly string[], jia: { hash: string; text: string | null } | null): Compared {
  // counted only when no input had one open already
  const clean = inputs.every((text) => !leftOpen(text));
  const found = { yiHash: sha256Hex(yi.merged), sameBlock: !yi.clean, yiUnpaired: clean ? leftOpen(yi.merged) : null };
  if (jia === null) return { outcome, ...found };
  return { outcome, ...found, jiaHash: jia.hash, same: found.yiHash === jia.hash, jiaUnpaired: clean && jia.text !== null ? leftOpen(jia.text) : null };
}

/** Whether the text ends inside a code fence or a `$$` block. */
function leftOpen(text: string): boolean {
  const next = fenceScanner({ math: true, container: true });
  for (const line of text.split("\n")) next(line);
  return next("") === "inside";
}
