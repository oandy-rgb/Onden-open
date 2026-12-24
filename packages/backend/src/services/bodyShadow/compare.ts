// One save's merge, replayed: the writer's edit W, made on the version P, against the run of edits S from P to the version H the server held
// (proposal §3.2). 甲 is the version the save stored; 乙 is replayMerge of P with S and W as two branches. Read only.
//
// Why a merge cannot be replayed (the `outcome` other than `computed`; `not_saved` is set when it is recorded, `error` by the caller):
//   chain_broken    P cannot be reached from H through edits this node holds (history from before the edit log, a text that is no version)
//   merged_on_path  a version on the way is one the server merged: its row names one of its two parents, so nothing after it can be replayed
//   parent_latest   an edit on the way was based on a text that is no version (`parent_by = 'latest'`)
//   parent_guessed  an edit on the way found its parent by its text, and an earlier version holds the same text
//   edit_unsound    an edit does not give the text of the version it made
//   too_large       over the replay's budget
import { sql } from "kysely";
import { blockSpans, blocksParsable, fenceScanner } from "@onden/markdown";
import { db } from "../../dbKysely.js";
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { sha256Hex } from "../../utils.js";
import { deriveBodyEditOps } from "../bodyEditOps.js";
import { REPLAY_BUDGET, replayMerge, type ReplayEdit, type ReplayResult } from "../bodyReplay/index.js";

export type Waiting = { note_id: string; writer_key: string | null; base_hash: string; head_hash: string };
type Outcome = "computed" | "chain_broken" | "merged_on_path" | "parent_latest" | "parent_guessed" | "edit_unsound" | "too_large" | "error";
type Compared = {
  outcome: Outcome; source?: "typed" | "derived" | "system"; jiaHash?: string; yiHash?: string; same?: boolean;
  sameBlock?: boolean | null; jiaUnpaired?: boolean | null; yiUnpaired?: boolean | null;
};
type Edit = { version_key: string; parent: string; parent_by: string; source: "typed" | "derived" | "system"; lands: string; ops: BodyEditOp[]; guessed: boolean };

/** The edits from `from` back towards `to`, newest first: the walk stops at `to`, at a version with no edit, after a merged one (nothing behind it can be
 *  replayed), or after `steps` more rows than the first.
 *  `guessed`: found by its text's hash while an earlier version of the note holds that text too, so it may be the wrong one. */
async function editsBack(noteId: string, from: string, to: string, steps: number): Promise<Edit[]> {
  return (await sql<Edit>`
    WITH RECURSIVE walk AS (
      SELECT e.version_key, e.parent_keys[1] AS parent, e.parent_by, e.source, e.lands, e.ops, e.gen, 1 AS depth
        FROM note_body_edits e WHERE e.note_id = ${noteId}::uuid AND e.version_key = ${from} AND ${from} <> ${to}
      UNION ALL
      SELECT e.version_key, e.parent_keys[1], e.parent_by, e.source, e.lands, e.ops, e.gen, w.depth + 1
        FROM walk w JOIN note_body_edits e ON e.note_id = ${noteId}::uuid AND e.version_key = w.parent
       WHERE w.parent <> ${to} AND w.depth <= ${steps} AND w.lands <> 'merged'
    )
    SELECT w.version_key, w.parent, w.parent_by, w.source, w.lands, w.ops,
           w.parent_by = 'hash' AND EXISTS (
             SELECT 1 FROM note_versions p JOIN note_versions o ON o.note_id = p.note_id AND o.unit = 'body' AND o.content_hash = p.content_hash
                    AND o.gen = w.gen AND o.kind <> 'set_aside' AND o.version_key NOT IN (p.version_key, w.version_key)
              JOIN note_versions c ON c.note_id = p.note_id AND c.unit = 'body' AND c.version_key = w.version_key
             WHERE p.note_id = ${noteId}::uuid AND p.unit = 'body' AND p.version_key = w.parent
               AND (COALESCE(o.clock_wall, 0), COALESCE(o.clock_counter, 0)) < (COALESCE(c.clock_wall, 0), COALESCE(c.clock_counter, 0))) AS guessed
      FROM walk w ORDER BY w.depth`.execute(db)).rows;
}

const doubt = (edit: Edit): Outcome | null => (edit.parent_by === "latest" ? "parent_latest" : edit.guessed ? "parent_guessed" : null);

async function textOf(noteId: string, key: string): Promise<{ text: string; hash: string } | null> {
  return (await sql<{ text: string; hash: string }>`
    SELECT b.content AS text, v.content_hash AS hash FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.version_key = ${key}`.execute(db)).rows[0] ?? null;
}

/** The version the server held when the writer saved: the latest one before the writer's that holds that text; null when the text is no version. */
async function headOf(noteId: string, writerKey: string, hash: string): Promise<string | null> {
  return (await sql<{ version_key: string }>`
    SELECT v.version_key FROM note_versions w JOIN note_versions v ON v.note_id = w.note_id AND v.unit = 'body' AND v.gen = w.gen
     WHERE w.note_id = ${noteId}::uuid AND w.unit = 'body' AND w.version_key = ${writerKey}
       AND v.content_hash = ${hash} AND v.kind <> 'set_aside' AND v.version_key <> w.version_key
       AND (COALESCE(v.clock_wall, 0), COALESCE(v.clock_counter, 0)) <= (COALESCE(w.clock_wall, 0), COALESCE(w.clock_counter, 0))
     ORDER BY COALESCE(v.clock_wall, 0) DESC, v.clock_counter DESC NULLS LAST, v.at DESC, v.ordinal DESC LIMIT 1`.execute(db)).rows[0]?.version_key ?? null;
}

/** Whether an edit on the path was made on a version older than `key` and saved after it: the server held `key` then, so it merged that save with it (the
 *  writer's text winning whole leaves such a row `exact`, with `key` off its chain). */
async function goesAround(noteId: string, path: Edit[], key: string): Promise<boolean> {
  return (await sql<{ found: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM note_versions k
        JOIN note_body_edits e ON e.note_id = k.note_id AND e.version_key = ANY(${path.map((e) => e.version_key)}::text[])
        JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
        JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
       WHERE k.note_id = ${noteId}::uuid AND k.unit = 'body' AND k.version_key = ${key}
         AND (COALESCE(p.clock_wall, 0), COALESCE(p.clock_counter, 0)) < (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0))
         AND (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0)) < (COALESCE(v.clock_wall, 0), COALESCE(v.clock_counter, 0))) AS found`.execute(db)).rows[0]!.found;
}

export async function compareMerge(merge: Waiting): Promise<Compared> {
  const { note_id: noteId, writer_key: writerKey } = merge;
  // The writer's own row is `merged` when the server stored another text than it sent: that is the edit to replay, not a merged version on the way.
  const writer = writerKey === null ? undefined : (await editsBack(noteId, writerKey, "", 0))[0];
  const headKey = writer ? await headOf(noteId, writerKey!, merge.head_hash) : null;
  if (!writer || headKey === null) return { outcome: "chain_broken" };
  const early = doubt(writer);
  if (early) return { outcome: early, source: writer.source };
  const base = await textOf(noteId, writer.parent);
  if (!base || base.hash !== merge.base_hash) return { outcome: "chain_broken", source: writer.source };

  const path = await editsBack(noteId, headKey, writer.parent, REPLAY_BUDGET.steps);
  const source = sourceOf([writer, ...path]);
  for (const edit of path) {
    const reason: Outcome | null = edit.lands === "merged" ? "merged_on_path" : doubt(edit);
    if (reason) return { outcome: reason, source };
  }
  const reached = headKey === writer.parent || path.at(-1)?.parent === writer.parent;
  if (!reached && (await goesAround(noteId, path, writer.parent))) return { outcome: "merged_on_path", source };
  if (path.length > REPLAY_BUDGET.steps) return { outcome: "too_large", source };
  if (!reached) return { outcome: "chain_broken", source };

  const head = await textOf(noteId, headKey);
  const stored = await textOf(noteId, writerKey!);
  if (!head || !stored) return { outcome: "chain_broken", source };
  let server: string | null = base.text;
  for (let i = path.length - 1; server !== null && i >= 0; i--) server = applyBodyEditOps(server, path[i]!.ops);
  const sent = applyBodyEditOps(base.text, writer.ops);
  if (server === null || sent === null || sha256Hex(server) !== head.hash || (writer.lands === "exact" && sha256Hex(sent) !== stored.hash)) {
    return { outcome: "edit_unsound", source };
  }

  const edits: ReplayEdit[] = [writer, ...path].map((e) => ({ key: e.version_key, parents: [e.parent], ops: e.ops }));
  const yi: ReplayResult = replayMerge({ base: { key: writer.parent, text: base.text }, edits });
  if (!yi.ok) return { outcome: yi.reason, source };
  const clean = !leftOpen(server) && !leftOpen(sent);
  const yiHash = sha256Hex(yi.text);
  return {
    outcome: "computed", source, jiaHash: stored.hash, yiHash, same: yiHash === stored.hash,
    sameBlock: touchSameBlock(base.text, writer.ops, deriveBodyEditOps(base.text, server)),
    jiaUnpaired: clean ? leftOpen(stored.text) : null,
    yiUnpaired: clean ? leftOpen(yi.text) : null,
  };
}

/** The coarsest way any edit of the two branches was made: a worked-out edit is often a whole stretch replaced, which a replay treats as one. */
function sourceOf(edits: Edit[]): "typed" | "derived" | "system" {
  return edits.some((e) => e.source === "derived") ? "derived" : edits.some((e) => e.source === "system") ? "system" : "typed";
}

/** Whether both branches' edits fall in one paragraph of the base (a block of the note; the text between two blocks belongs to the one before).
 *  Null when the text is too long to cut into blocks. */
function touchSameBlock(base: string, a: readonly BodyEditOp[], b: readonly BodyEditOp[]): boolean | null {
  if (!blocksParsable(base)) return null;
  const starts = [...new Set(blockSpans(base).map((block) => block.start))];
  const paragraphOf = (pos: number) => starts.filter((start) => start <= pos).length;
  const touched = (ops: readonly BodyEditOp[]) => {
    const found = new Set<number>();
    for (const [pos, del] of ops) for (let i = paragraphOf(pos); i <= paragraphOf(pos + Math.max(del, 1) - 1); i++) found.add(i);
    return found;
  };
  const first = touched(a);
  return [...touched(b)].some((i) => first.has(i));
}

/** Whether the text ends inside a code fence or a `$$` block. */
function leftOpen(text: string): boolean {
  const next = fenceScanner({ math: true, container: true });
  for (const line of text.split("\n")) next(line);
  return next("") === "inside";
}
