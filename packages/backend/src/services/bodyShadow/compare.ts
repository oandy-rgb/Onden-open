// One merge, replayed (proposal §3.2). Read only. 甲 is what people see, 乙 is replayMerge of a base version with each side's run of edits as a branch:
//   a save's merge     the writer's edit W, made on the version P, and the run S from P to the version H the server held; 甲 is the version stored;
//   the view of heads  the run from each head back to the newest version all come from; 甲 is the view (batch 3).
//
// Why a merge cannot be replayed (the `outcome` other than `computed`; `not_saved` is set when it is recorded, `error` by the caller):
//   chain_broken    the sides cannot be traced to one version through edits this node holds (history from before the edit log, a text that is no
//                   version, a head whose version or edit has not arrived)
//   merged_on_path  a version on the way is one the server merged: its row names one of its two parents, so nothing after it can be replayed
//   parent_latest   an edit on the way was based on a text that is no version (`parent_by = 'latest'`)
//   parent_guessed  an edit on the way found its parent by its text, and an earlier version holds the same text
//   edit_unsound    an edit does not give the text of the version it made
//   not_merged      (heads only) replayed, but the view did not merge the heads (they name no one base: `needs-decision`), so there is no 甲
//   too_large       over the replay's budget
import { sql } from "kysely";
import { blockSpans, blocksParsable, fenceScanner } from "@onden/markdown";
import { db } from "../../dbKysely.js";
import { applyBodyEditOps, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { sha256Hex } from "../../utils.js";
import { deriveBodyEditOps } from "../bodyEditOps.js";
import { REPLAY_BUDGET, replayMerge, type ReplayEdit, type ReplayResult } from "../bodyReplay/index.js";
import { doubt, editsBack, traceHeads, versionText, whyNot, type Edit } from "../bodyLineage.js";

export type Waiting = { note_id: string; writer_key: string | null; base_hash: string; head_hash: string; heads: Array<{ o: string; s: number; h: string }> | null; jia_hash: string | null };
type Branch = { edits: Edit[]; text: string };
type Outcome = "computed" | "not_merged" | "chain_broken" | "merged_on_path" | "parent_latest" | "parent_guessed" | "edit_unsound" | "too_large" | "error";
type Compared = {
  outcome: Outcome; source?: "typed" | "derived" | "system"; jiaHash?: string; yiHash?: string; same?: boolean;
  sameBlock?: boolean | null; jiaUnpaired?: boolean | null; yiUnpaired?: boolean | null;
};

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
  return merge.heads === null ? compareSave(merge) : compareHeads(merge.note_id, merge.heads, merge.jia_hash);
}

/** A save's merge: the server's run of edits from the writer's base to what it held, beside the writer's one edit. */
async function compareSave(merge: Waiting): Promise<Compared> {
  const { note_id: noteId, writer_key: writerKey } = merge;
  // The writer's own row is `merged` when the server stored another text than it sent: that is the edit to replay, not a merged version on the way.
  const writer = writerKey === null ? undefined : (await editsBack(noteId, writerKey, "", 0))[0];
  const headKey = writer ? await headOf(noteId, writerKey!, merge.head_hash) : null;
  if (!writer || headKey === null) return { outcome: "chain_broken" };
  const early = doubt(writer);
  if (early) return { outcome: early, source: writer.source };
  const base = await versionText(noteId, writer.parent);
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

  const head = await versionText(noteId, headKey);
  const stored = await versionText(noteId, writerKey!);
  if (!head || !stored) return { outcome: "chain_broken", source };
  const server = applied(base.text, path);
  const sent = applyBodyEditOps(base.text, writer.ops);
  if (server === null || sent === null || sha256Hex(server) !== head.hash || (writer.lands === "exact" && sha256Hex(sent) !== stored.hash)) {
    return { outcome: "edit_unsound", source };
  }
  return replayed({ key: writer.parent, text: base.text }, [{ edits: path, text: server }, { edits: [writer], text: sent }], source, stored);
}

/** The merge a view was made of (batch 3): each head's run of edits back to the newest version all of them come from. Everything read here travels
 *  between nodes and never changes (the versions, their edits), so two nodes holding the same heads replay the same edits, whatever arrived first. */
async function compareHeads(noteId: string, heads: NonNullable<Waiting["heads"]>, jiaHash: string | null): Promise<Compared> {
  const traced = await traceHeads(noteId, heads);
  if (!traced) return { outcome: "chain_broken" };
  const { tips, lines, fork } = traced;
  if (fork === undefined) return { outcome: lines.some((line) => line.length > REPLAY_BUDGET.steps) ? "too_large" : "chain_broken" };
  const base = await versionText(noteId, fork);
  if (!base) return { outcome: "chain_broken" };

  const paths: Edit[][] = [];
  for (const tip of tips) paths.push(await editsBack(noteId, tip, fork, REPLAY_BUDGET.steps));
  const source = sourceOf(paths.flat());
  for (let i = 0; i < paths.length; i++) {
    const reason = whyNot(paths[i]!, tips[i]!, fork);
    if (reason) return { outcome: reason, source };
  }
  const branches: Branch[] = [];
  for (let i = 0; i < paths.length; i++) {
    const text = applied(base.text, paths[i]!);
    if (text === null || sha256Hex(text) !== heads[i]!.h) return { outcome: "edit_unsound", source };
    branches.push({ edits: paths[i]!, text });
  }
  // 甲 is the view's text, hashed when it was worked out; the text itself may since have been cleaned up
  const view = (await sql<{ text: string | null }>`SELECT content AS text FROM blobs WHERE hash = ${jiaHash}`.execute(db)).rows[0];
  return replayed({ key: fork, text: base.text }, branches, source, jiaHash === null ? null : { hash: jiaHash, text: view?.text ?? null });
}

/** The text a run of edits (newest first) gives from `base`; null when one does not fit. */
function applied(base: string, path: Edit[]): string | null {
  let text: string | null = base;
  for (let i = path.length - 1; text !== null && i >= 0; i--) text = applyBodyEditOps(text, path[i]!.ops);
  return text;
}

/** The one place 乙 is worked out and set beside 甲, for both kinds of merge: `branches` are the runs of edits from `base`, with the text each gives. */
function replayed(base: { key: string; text: string }, branches: Branch[], source: Edit["source"], jia: { hash: string; text: string | null } | null): Compared {
  // a version two branches share is one edit
  const edits = new Map<string, ReplayEdit>(branches.flatMap((b) => b.edits).map((e) => [e.version_key, { key: e.version_key, parents: [e.parent], ops: e.ops }]));
  const yi: ReplayResult = replayMerge({ base, edits: [...edits.values()] });
  if (!yi.ok) return { outcome: yi.reason, source };
  // counted only when no input had one open already
  const clean = branches.every((b) => !leftOpen(b.text));
  const changes = branches.map((b) => (b.edits.length === 1 ? b.edits[0]!.ops : deriveBodyEditOps(base.text, b.text)));
  const yiHash = sha256Hex(yi.text);
  const found = { source, yiHash, sameBlock: touchSameBlock(base.text, changes), yiUnpaired: clean ? leftOpen(yi.text) : null };
  if (jia === null) return { outcome: "not_merged", ...found };
  return { outcome: "computed", ...found, jiaHash: jia.hash, same: yiHash === jia.hash, jiaUnpaired: clean && jia.text !== null ? leftOpen(jia.text) : null };
}

/** The coarsest way any edit of the two branches was made: a worked-out edit is often a whole stretch replaced, which a replay treats as one. */
function sourceOf(edits: Edit[]): "typed" | "derived" | "system" {
  return edits.some((e) => e.source === "derived") ? "derived" : edits.some((e) => e.source === "system") ? "system" : "typed";
}

/** Whether two of the branches' edits fall in one paragraph of the base (a block of the note; the text between two blocks belongs to the one before).
 *  Null when the text is too long to cut into blocks. */
function touchSameBlock(base: string, branches: ReadonlyArray<readonly BodyEditOp[]>): boolean | null {
  if (!blocksParsable(base)) return null;
  const starts = [...new Set(blockSpans(base).map((block) => block.start))];
  const paragraphOf = (pos: number) => starts.filter((start) => start <= pos).length;
  const touched = (ops: readonly BodyEditOp[]) => {
    const found = new Set<number>();
    for (const [pos, del] of ops) for (let i = paragraphOf(pos); i <= paragraphOf(pos + Math.max(del, 1) - 1); i++) found.add(i);
    return found;
  };
  const seen = new Set<number>();
  for (const paragraphs of branches.map(touched)) {
    if ([...paragraphs].some((i) => seen.has(i))) return true;
    for (const i of paragraphs) seen.add(i);
  }
  return false;
}

/** Whether the text ends inside a code fence or a `$$` block. */
function leftOpen(text: string): boolean {
  const next = fenceScanner({ math: true, container: true });
  for (const line of text.split("\n")) next(line);
  return next("") === "inside";
}
