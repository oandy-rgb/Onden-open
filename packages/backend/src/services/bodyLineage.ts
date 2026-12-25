// A note's versions read as a line of edits (note_body_edits, migration 307): what each version was made from, and whether that can be trusted.
// Read only. Its readers are the shadow comparison (services/bodyShadow/compare.ts) and the merge of a note's heads (services/noteMerge).
// Everything read here travels between nodes with the versions, so two nodes holding the same history answer the same.
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import type { BodyEditOp } from "../spine/bodyEditOps.js";
import { REPLAY_BUDGET } from "./bodyReplay/index.js";

/** Why a run of edits cannot be followed (services/bodyShadow/compare.ts says what each means). */
type Unreplayable = "chain_broken" | "merged_on_path" | "parent_latest" | "parent_guessed" | "shared_beyond_base" | "too_large";
export type Edit = { version_key: string; parent: string; parent_by: string; source: "typed" | "derived" | "system"; lands: string; ops: BodyEditOp[]; guessed: boolean };

/** The edits from `from` back towards `to`, newest first: the walk stops at `to`, at a version with no edit, after a merged one (nothing behind it can be
 *  replayed), or after `steps` more rows than the first.
 *  `guessed`: found by its text's hash while an earlier version of the note holds that text too, so it may be the wrong one. */
export async function editsBack(noteId: string, from: string, to: string, steps: number): Promise<Edit[]> {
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

export const doubt = (edit: Edit): Unreplayable | null => (edit.parent_by === "latest" ? "parent_latest" : edit.guessed ? "parent_guessed" : null);

export async function versionText(noteId: string, key: string): Promise<{ text: string; hash: string } | null> {
  return (await sql<{ text: string; hash: string }>`
    SELECT b.content AS text, v.content_hash AS hash FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.version_key = ${key}`.execute(db)).rows[0] ?? null;
}

/** The version a write made of the text it left (by its stamp: a version's key names it). */
async function versionOfWrite(noteId: string, head: { o: string; s: number; h: string }): Promise<string | null> {
  return (await sql<{ version_key: string }>`
    SELECT version_key FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND content_hash = ${head.h} AND kind <> 'set_aside'
       AND starts_with(version_key, ${`s:${head.o}:${head.s}:`}) ORDER BY ordinal DESC, version_key LIMIT 1`.execute(db)).rows[0]?.version_key ?? null;
}

/** `from` and the versions it was made from, one by one, as far as the edit log goes (at most one past the replay's budget). Keys only. */
async function lineOf(noteId: string, from: string): Promise<string[]> {
  return (await sql<{ key: string }>`
    WITH RECURSIVE line AS (
      SELECT ${from}::text AS key, 0 AS depth
      UNION ALL
      SELECT e.parent_keys[1], l.depth + 1 FROM line l JOIN note_body_edits e ON e.note_id = ${noteId}::uuid AND e.version_key = l.key
       WHERE l.depth <= ${REPLAY_BUDGET.steps}
    )
    SELECT key FROM line ORDER BY depth`.execute(db)).rows.map((r) => r.key);
}

/** Why a branch's run of edits (newest first, from `tip` to `base`) cannot be replayed, if it cannot. */
function whyNot(path: Edit[], tip: string, base: string): Unreplayable | null {
  for (const edit of path) {
    const reason: Unreplayable | null = edit.lands === "merged" ? "merged_on_path" : doubt(edit);
    if (reason) return reason;
  }
  if (path.length > REPLAY_BUDGET.steps) return "too_large";
  return tip !== base && path.at(-1)?.parent !== base ? "chain_broken" : null;
}

type HeadWrite = { o: string; s: number; h: string };

/** Each head's version (named by the write that made it: stamp and text hash), the versions behind each, and `fork`, the newest one all of them come
 *  from (undefined: none within reach). Null when a head's version is not held. */
async function traceHeads(noteId: string, heads: ReadonlyArray<HeadWrite>): Promise<{ tips: string[]; lines: string[][]; fork: string | undefined } | null> {
  const tips: string[] = [];
  for (const head of heads) {
    const key = await versionOfWrite(noteId, head);
    if (key === null) return null;
    tips.push(key);
  }
  const lines: string[][] = [];
  for (const tip of tips) lines.push(await lineOf(noteId, tip));
  const rest = lines.slice(1).map((line) => new Set(line));
  return { tips, lines, fork: lines[0]?.find((key) => rest.every((line) => line.has(key))) };
}

/** Whether an edit on `path` was made on a version older than one of `keys` and saved after it, by a node that had written that one itself: that node held
 *  it, so it merged its save with it, and the edit's row names one parent of two. A row written before such a save said `merged` also when the writer's text
 *  won whole reads `exact` (services/bodyEdits.ts `overNewer`); this finds it where the server wrote both. */
async function goesAround(noteId: string, path: Edit[], keys: string[]): Promise<boolean> {
  return (await sql<{ found: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM note_versions k
        JOIN note_body_edits e ON e.note_id = k.note_id AND e.version_key = ANY(${path.map((e) => e.version_key)}::text[])
        JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
        JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
       WHERE k.note_id = ${noteId}::uuid AND k.unit = 'body' AND k.version_key = ANY(${keys}::text[])
         AND starts_with(k.version_key, 's:') AND split_part(k.version_key, ':', 2) = split_part(v.version_key, ':', 2)
         AND (COALESCE(p.clock_wall, 0), COALESCE(p.clock_counter, 0)) < (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0))
         AND (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0)) < (COALESCE(v.clock_wall, 0), COALESCE(v.clock_counter, 0))) AS found`.execute(db)).rows[0]!.found;
}

type CommonVersion = { text: string } | { reason: Unreplayable };

/** The newest version all of `heads` were made from, or why this node cannot trace them all to one through edits it can trust: a history it does not hold
 *  whole, a version the server merged, a guessed parent, or more versions than the replay's budget. */
export async function commonVersion(noteId: string, heads: ReadonlyArray<HeadWrite>): Promise<CommonVersion> {
  const traced = await traceHeads(noteId, heads);
  if (!traced) return { reason: "chain_broken" };
  const { tips, lines, fork } = traced;
  if (fork === undefined) return { reason: lines.some((line) => line.length > REPLAY_BUDGET.steps) ? "too_large" : "chain_broken" };
  // One base merges them all only if no two share anything since it: what two got from a later version would be read as two changes, and an added
  // paragraph one of them then edited would be shown twice.
  const sharedBeyond = lines.some((line, i) => lines.slice(i + 1).some((other) => line.find((key) => other.includes(key)) !== fork));
  if (sharedBeyond) return { reason: "shared_beyond_base" };
  const paths: Edit[][] = [];
  for (const tip of tips) paths.push(await editsBack(noteId, tip, fork, REPLAY_BUDGET.steps));
  for (let i = 0; i < paths.length; i++) {
    const reason = whyNot(paths[i]!, tips[i]!, fork);
    if (reason) return { reason };
  }
  for (let i = 0; i < paths.length; i++) {
    const others = paths.flatMap((path, j) => (j === i ? [] : path.map((e) => e.version_key)));
    if (await goesAround(noteId, paths[i]!, others)) return { reason: "merged_on_path" };
  }
  const base = await versionText(noteId, fork);
  return base ? { text: base.text } : { reason: "chain_broken" };
}
