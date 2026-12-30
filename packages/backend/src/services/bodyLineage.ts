// A note's versions read as a history of edits (note_body_edits, migration 307): what each version was made from, and whether that can be trusted.
// Read only. Its readers are the merge of a note's heads (services/noteMerge: mergeByHistory, through merges), the saves that record what they hold
// (watchHeldVersions).
// Everything read here travels between nodes with the versions, so two nodes holding the same history answer the same.
import { sql } from "kysely";
import type { BodyMerge } from "./eventLog/index.js";
import { db } from "../dbKysely.js";
import { PARENT_KEYS_SQL, parentsOfRow, type Holds } from "../spine/bodyParents.js";
import { versionsBeside } from "../spine/noteConflicts.js";
import { compareStamps, readUnit, shownHeadsOf } from "../spine/stampedMerge/index.js";
import { sha256Hex } from "../utils.js";
import type { BlockMoveRecord } from "../spine/bodyEditMoves.js";
import type { BodyEditOp } from "../spine/bodyEditOps.js";
import { movesAcross, type Drag } from "./blockMoves/index.js";
import { deriveBodyEditOps } from "./bodyEditOps.js";
import { REPLAY_BUDGET } from "./bodyReplay/index.js";

/** Why a run of edits cannot be followed:
 *    chain_broken    a text needed is not held here, or the sides cannot be traced to one version through edits this node holds
 *    merged_on_path  a version on the way is one the server merged: its row names one of its two parents
 *    parent_latest   the writer's edit is on another text than the one it started from
 *    parent_guessed  an edit on the way found its parent by its text, and an earlier version holds the same text
 *    too_large       over the replay's budget */
export type Unreplayable = "chain_broken" | "merged_on_path" | "parent_latest" | "parent_guessed" | "too_large";
export type Edit = { version_key: string; parent: string; parent_by: string; source: "typed" | "derived" | "system"; lands: string; ops: BodyEditOp[]; moves: BlockMoveRecord[] | null; guessed: boolean };

/** The edits from `from` back towards `to`, newest first: the walk stops at `to`, at a version with no edit, after a merged one (nothing behind it can be
 *  replayed), or after `steps` more rows than the first.
 *  `guessed`: found by its text's hash while an earlier version of the note holds that text too, so it may be the wrong one. */
async function editsBack(noteId: string, from: string, to: string, steps: number): Promise<Edit[]> {
  return (await sql<Edit>`
    WITH RECURSIVE walk AS (
      SELECT e.version_key, e.parent_keys[1] AS parent, e.parent_by, e.source, e.lands, e.ops, e.moves, e.gen, 1 AS depth
        FROM note_body_edits e WHERE e.note_id = ${noteId}::uuid AND e.version_key = ${from} AND ${from} <> ${to}
      UNION ALL
      SELECT e.version_key, e.parent_keys[1], e.parent_by, e.source, e.lands, e.ops, e.moves, e.gen, w.depth + 1
        FROM walk w JOIN note_body_edits e ON e.note_id = ${noteId}::uuid AND e.version_key = w.parent
       WHERE w.parent <> ${to} AND w.depth <= ${steps} AND w.lands <> 'merged'
    )
    SELECT w.version_key, w.parent, w.parent_by, w.source, w.lands, w.ops, w.moves,
           w.parent_by = 'hash' AND EXISTS (
             SELECT 1 FROM note_versions p JOIN note_versions o ON o.note_id = p.note_id AND o.unit = 'body' AND o.content_hash = p.content_hash
                    AND o.gen = w.gen AND o.kind <> 'set_aside' AND o.version_key NOT IN (p.version_key, w.version_key)
              JOIN note_versions c ON c.note_id = p.note_id AND c.unit = 'body' AND c.version_key = w.version_key
             WHERE p.note_id = ${noteId}::uuid AND p.unit = 'body' AND p.version_key = w.parent
               AND (COALESCE(o.clock_wall, 0), COALESCE(o.clock_counter, 0)) < (COALESCE(c.clock_wall, 0), COALESCE(c.clock_counter, 0))) AS guessed
      FROM walk w ORDER BY w.depth`.execute(db)).rows;
}

const doubt = (edit: Edit): Unreplayable | null => (edit.parent_by === "latest" ? "parent_latest" : edit.guessed ? "parent_guessed" : null);

async function versionText(noteId: string, key: string): Promise<{ text: string; hash: string } | null> {
  return (await sql<{ text: string; hash: string }>`
    SELECT b.content AS text, v.content_hash AS hash FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.version_key = ${key}`.execute(db)).rows[0] ?? null;
}

/** The write that made a version, by its key and clock. */
function writeOf({ key, wall, counter }: { key: string; wall: string | null; counter: number | null }) {
  const [, origin = key, seq = "0"] = /^s:([^:]+):(\d+):/.exec(key) ?? [];
  return { wall: Number(wall ?? 0), counter: counter ?? 0, origin, seq: Number(seq) };
}

/** How many edits back the moves of a text are looked for. */
const MOVES_WITHIN = 200;

/** The edits of `back` (newest first) that lead here from `base`, the newest at the front, each on the text the one before it left; null where none do.
 *  A `base` that is no version of the note is a view of several (services/shownBody.ts): the way starts at the save made over one, whose edit is on another
 *  text (`latest`) and is worked out here from `base` instead, with the drags recorded `on` it. Of several such saves, each over a view of its own, the one
 *  that recorded a drag on this one. */
async function wayFrom(noteId: string, base: string, back: readonly Edit[]): Promise<Edit[] | null> {
  const baseHash = sha256Hex(base);
  const holdsBase = new Set((await sql<{ key: string }>`
    SELECT version_key AS key FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND content_hash = ${baseHash}
       AND version_key = ANY(${back.map((e) => e.parent)}::text[])`.execute(db)).rows.map((r) => r.key));
  const onItsParent = (e: Edit): Edit => ({ ...e, moves: e.moves?.filter((m) => m.on === undefined) ?? null });
  const fromVersion = back.findIndex((e) => holdsBase.has(e.parent));
  if (fromVersion >= 0) return back.slice(0, fromVersion + 1).map(onItsParent);
  const overViews = back.filter((e) => e.parent_by === "latest");
  const fromView = back.indexOf((overViews.find((e) => e.moves?.some((m) => m.on === baseHash)) ?? overViews[0])!), first = back[fromView];
  const left = first && (await versionText(noteId, first.version_key))?.text;
  if (!first || left === undefined) return null;
  return [...back.slice(0, fromView).map(onItsParent), { ...first, ops: deriveBodyEditOps(base, left), moves: first.moves?.filter((m) => m.on === baseHash) ?? null }];
}

/** The blocks this note's writers dragged on the way from `base` to `text`, as their edits recorded it (movesAcross); none where the edits do not lead
 *  there: a version is missing, or the server merged one on the way. `writer`: the write that left `text`; another version may hold the same text and have
 *  come to it without a drag, and not every device need have that one yet. */
export async function movesBetween(noteId: string, base: string, { text, writer }: { text: string; writer: { origin: string; seq: number } }): Promise<Drag[]> {
  const tip = (await sql<{ key: string }>`
    SELECT version_key AS key FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND content_hash = ${sha256Hex(text)} AND kind <> 'set_aside'
     ORDER BY starts_with(version_key, ${`s:${writer.origin}:${writer.seq}:`}) DESC, COALESCE(clock_wall, 0) DESC, COALESCE(clock_counter, 0) DESC, version_key DESC LIMIT 1`.execute(db)).rows[0]?.key;
  if (tip === undefined) return [];
  const back = await editsBack(noteId, tip, "", MOVES_WITHIN);
  if (!back.some((e) => e.moves?.length)) return [];
  const way = await wayFrom(noteId, base, back);
  if (!way || way.some((e) => e.lands === "merged")) return [];
  const by = new Map((await sql<{ key: string; wall: string | null; counter: number | null }>`
    SELECT version_key AS key, clock_wall AS wall, clock_counter AS counter FROM note_versions
     WHERE note_id = ${noteId}::uuid AND unit = 'body' AND version_key = ANY(${way.map((e) => e.version_key)}::text[])`.execute(db)).rows.map((r) => [r.key, writeOf(r)]));
  return movesAcross(way.reverse().map((e) => ({ ...e, by: by.get(e.version_key)! })));
}

/** One head of a note's body, as the write that made it: stamp and text hash. */
type HeadWrite = { o: string; s: number; h: string; wall: number; counter: number };

/** The version a write made of the text it left: by its stamp (a version's key names it). A head a save left standing may have been written again under
 *  another number (migration 325), its time and text unchanged: then by those. */
async function versionOfWrite(noteId: string, head: HeadWrite): Promise<string | null> {
  return (await sql<{ version_key: string }>`
    SELECT version_key FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND content_hash = ${head.h} AND kind <> 'set_aside'
       AND (starts_with(version_key, ${`s:${head.o}:${head.s}:`}) OR (clock_wall = ${head.wall} AND clock_counter = ${head.counter}))
     ORDER BY starts_with(version_key, ${`s:${head.o}:${head.s}:`}) DESC, ordinal DESC, version_key LIMIT 1`.execute(db)).rows[0]?.version_key ?? null;
}

/** Whether an edit on `path` was made on a version older than one of `keys` and saved after it, by a node that had written that one itself: that node held
 *  it, so it merged its save with it, and the edit's row names one parent of two. A row written before such a save said `merged` also when the writer's text
 *  won whole reads `exact` (services/bodyEdits.ts `overNewer`); this finds it where the server wrote both. */
async function goesAround(noteId: string, path: readonly string[], keys: readonly string[]): Promise<boolean> {
  return (await sql<{ found: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM note_versions k
        JOIN note_body_edits e ON e.note_id = k.note_id AND e.version_key = ANY(${[...path]}::text[]) AND cardinality(e.parent_keys) = 1
        JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
        JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
       WHERE k.note_id = ${noteId}::uuid AND k.unit = 'body' AND k.version_key = ANY(${[...keys]}::text[])
         AND starts_with(k.version_key, 's:') AND split_part(k.version_key, ':', 2) = split_part(v.version_key, ':', 2)
         AND (COALESCE(p.clock_wall, 0), COALESCE(p.clock_counter, 0)) < (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0))
         AND (COALESCE(k.clock_wall, 0), COALESCE(k.clock_counter, 0)) < (COALESCE(v.clock_wall, 0), COALESCE(v.clock_counter, 0))) AS found`.execute(db)).rows[0]!.found;
}

/** What a write of a note's body knows about what its writer saw. */
type BodyWrite = {
  /** The text the writer started from (`base_markdown`); undefined when the write does not say. */
  base: string | undefined;
  /** The text the note showed, which this write replaces, and the text it stores. */
  replaced: string;
  stored: string;
  /** The note showed a view of two heads (services/shownBody.ts). */
  overView: boolean;
  /** The server's merge of the writer's text with newer text left conflicts. */
  conflicted: boolean;
};

const linesOf = (texts: readonly string[]): Set<string> => new Set(texts.flatMap((t) => t.split("\n")).map((l) => l.trimEnd()).filter((l) => l !== ""));

/**
 * THE answer to which versions a write of the note's body ended, for its change record (spine/bodyParents.ts). Call before the write, while the heads it
 * ends still stand; call what it returns once the body is written. That answers:
 *   undefined                  an ordinary write (on the text the note held): nothing to add to its record.
 *   no versions                a write over a view that cannot say what it ended, or one of them is no version here: no parent of it is to be believed.
 *   versions                   those of the heads the write ended. The database decides which end (spine/noteConflicts.ts versionsBeside says which were left).
 *   versions, `incomplete`     and the write may hold part of a version left standing, which parents cannot say: for a person choosing only, never for an
 *                              automatic merge (it would show that part twice, or drop it). So when a version is left standing and
 *                                - the screen (`replaced`) is not the whole text of one that ended: it mixes in the other's words, among them what has no
 *                                  line of its own to look for (a paragraph the other removed, a line it added that reads like one already there); or
 *                                - what the writer saw or what was stored carries a line that only a version left standing has (pasted in by hand).
 */
export async function watchHeldVersions(workspaceId: string, noteId: string, write: BodyWrite): Promise<() => Promise<Holds | undefined>> {
  const { base, replaced, stored, overView, conflicted } = write;
  if (!overView && (base === undefined || base === replaced)) return async () => undefined;
  const cannotSay = async () => (overView ? { versions: [], incomplete: false } : undefined);
  // the writer saw what they replaced (a save over a view), or the server merged it in whole (a clean merge)
  if (base === undefined || conflicted) return cannotSay;
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  const before: Array<{ text: string; key: string | null }> = [];
  for (const head of unit ? shownHeadsOf(unit) : []) {
    const text = head.value as string;
    const { origin, seq, wall, counter } = head.stamp;
    before.push({ text, key: await versionOfWrite(noteId, { o: origin, s: seq, h: sha256Hex(text), wall, counter }) });
  }
  return async () => {
    const standing = await versionsBeside(workspaceId, noteId);
    const isStanding = (head: { text: string }) => standing.has(sha256Hex(head.text));
    const ended = before.filter((head) => !isStanding(head));
    const keys = ended.flatMap((head) => head.key ?? []);
    if (keys.length === 0 || keys.length !== ended.length) return cannotSay();
    const whole = linesOf(ended.map((head) => head.text));
    const carried = linesOf([replaced, stored]);
    const incomplete = (standing.size > 0 && !ended.some((head) => head.text === replaced))
      || [...linesOf(before.filter(isStanding).map((head) => head.text))].some((line) => carried.has(line) && !whole.has(line));
    return { versions: [...new Set(keys)].sort(), incomplete };
  };
}

/**
 * Whether a save may say it was made from `base`: `stored` carries every change `base` made on the version(s) it was written from, as far as the writer
 * kept it (`sent`): what base added and the writer kept is there, what base removed and the writer left out is not back. A save from a window left open on
 * a version the screen does not show is merged with the shown text, which may never have had base's changes; saying it was made from base then lets a later
 * join with any other write on base (here, or on a device not heard yet) read base's own changes as removed. Only this record's own texts decide it, so
 * every device and order gives the same answer.
 *   base is no version of this note   it is a view put together of two versions; which of its lines were changes is not known here, so every line the
 *                                     writer kept has to be there.
 *   a version whose parents are not known here   no: nothing shows its changes are carried.
 */
export async function mayNameBase(noteId: string, base: string, sent: string, stored: string): Promise<boolean> {
  const rows = (await sql<{ text: string | null }>`
    SELECT b.content AS text FROM note_versions v
      LEFT JOIN note_body_edits e ON e.note_id = v.note_id AND e.version_key = v.version_key
      LEFT JOIN LATERAL unnest(${sql.raw(PARENT_KEYS_SQL)}) AS p(key) ON true
      LEFT JOIN note_versions pv ON pv.note_id = v.note_id AND pv.unit = 'body' AND pv.version_key = p.key
      LEFT JOIN blobs b ON b.hash = pv.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.content_hash = ${sha256Hex(base)}`.execute(db)).rows;
  const parents = rows.flatMap((r) => r.text ?? []);
  if (rows.length > 0 && parents.length === 0) return false;
  const had = linesOf(parents), everyParent = parents.map((t) => linesOf([t]));
  const [mine, kept, now] = [linesOf([base]), linesOf([sent]), linesOf([stored])];
  const added = [...mine].filter((line) => !had.has(line) && kept.has(line));
  const removed = [...had].filter((line) => everyParent.every((p) => p.has(line)) && !mine.has(line) && !kept.has(line));
  return added.every((line) => now.has(line)) && removed.every((line) => !now.has(line));
}

/** The versions behind `tips` (them included), as far as the edit log goes: each with the versions it comes from and whether those can be believed.
 *  `held`: the version has an edit here. At most `limit` of them, the nearest first; what lies beyond reads as unknown. */
/** `doubted`: why the versions it names cannot be believed (null: they can). `line`: it names one parent, the one its edit is made on. */
type Node = { keys: string[]; doubted: Unreplayable | null; line: boolean };

async function graphOf(noteId: string, tips: readonly string[], limit: number, partialHolds: boolean): Promise<Map<string, Node>> {
  const rows = (await sql<{ key: string; parent_keys: string[] | null; parent_by: string; lands: string }>`
    WITH RECURSIVE reach(key) AS (
      SELECT t.key FROM unnest(${[...tips]}::text[]) AS t(key)
      UNION
      SELECT p.key FROM reach r JOIN note_body_edits e ON e.note_id = ${noteId}::uuid AND e.version_key = r.key
        CROSS JOIN LATERAL unnest(${sql.raw(PARENT_KEYS_SQL)}) AS p(key)
    )
    SELECT r.key, e.parent_keys, e.parent_by, e.lands FROM (SELECT key FROM reach LIMIT ${limit}) r
      LEFT JOIN note_body_edits e ON e.note_id = ${noteId}::uuid AND e.version_key = r.key`.execute(db)).rows;
  return new Map(rows.map((r): [string, Node] => {
    if (r.parent_keys === null) return [r.key, { keys: [], doubted: "chain_broken", line: false }];
    const { keys, certain, partial } = parentsOfRow({ parent_keys: r.parent_keys, parent_by: r.parent_by, lands: r.lands, guessed: false });
    const believed = certain && (partialHolds || !partial);
    return [r.key, { keys, doubted: believed ? null : r.lands === "merged" ? "merged_on_path" : "parent_latest", line: r.parent_keys.length === 1 }];
  }));
}

/** `tip` and everything behind it. */
function behind(graph: ReadonlyMap<string, Node>, tips: Iterable<string>): Set<string> {
  const all = new Set(tips);
  for (const key of all) for (const parent of graph.get(key)?.keys ?? []) all.add(parent); // a Set is walked through what is added to it
  return all;
}

/** Whether versions behind `tips` name each other as parents in a ring, which only a damaged record does: which of them is newer cannot be said. */
function ringed(graph: ReadonlyMap<string, Node>, tips: Iterable<string>): boolean {
  const above = new Set<string>(), cleared = new Set<string>(), stack = [...tips];
  while (stack.length > 0) {
    const key = stack.at(-1)!;
    if (above.has(key) || cleared.has(key)) { // everything behind it has been walked
      stack.pop();
      above.delete(key);
      cleared.add(key);
      continue;
    }
    above.add(key);
    for (const parent of graph.get(key)?.keys ?? []) {
      if (above.has(parent)) return true;
      if (!cleared.has(parent)) stack.push(parent);
    }
  }
  return false;
}

/** Of the versions every one of `groups` comes from (a group comes from what any of its versions comes from), those no other of them comes from: one for a
 *  plain fork, two when two nodes each wrote over the same merge. Or why they cannot be named: something on the way down to them cannot be believed or
 *  is not held, or the record behind the groups holds a ring. */
async function newestCommon(noteId: string, graph: ReadonlyMap<string, Node>, groups: ReadonlyArray<readonly string[]>): Promise<string[] | Unreplayable> {
  const lines = groups.map((group) => behind(graph, group));
  const common = [...lines[0]!].filter((key) => lines.every((line) => line.has(key)));
  const shared = new Set(common);
  const way = [...behind(graph, groups.flat())].filter((key) => !shared.has(key));
  if (way.length > REPLAY_BUDGET.steps) return "too_large";
  const doubted = way.map((key) => graph.get(key)?.doubted ?? (graph.has(key) ? null : "chain_broken")).find((reason) => reason !== null);
  if (doubted) return doubted;
  if (common.length === 0 || ringed(graph, groups.flat())) return "chain_broken";
  if (await anyGuessed(noteId, way)) return "parent_guessed";
  // records written before a server merge said so (goesAround)
  const ways = lines.map((line) => [...line].filter((key) => !shared.has(key)));
  for (const [i, path] of ways.entries()) {
    const others = ways.flatMap((other, j) => (j === i ? [] : other));
    if (path.length && others.length && (await goesAround(noteId, path, others))) return "merged_on_path";
  }
  const older = new Set(common.flatMap((key) => graph.get(key)?.keys ?? []));
  return common.filter((key) => !older.has(key)).sort(); // at least one: there is no ring
}

/** Whether the parent of one of these versions was found by its text while an earlier version holds the same text (editsBack's `guessed`). */
async function anyGuessed(noteId: string, keys: readonly string[]): Promise<boolean> {
  return (await sql<{ found: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM note_body_edits e
        JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
        JOIN note_versions o ON o.note_id = p.note_id AND o.unit = 'body' AND o.content_hash = p.content_hash AND o.gen = e.gen AND o.kind <> 'set_aside'
             AND o.version_key NOT IN (p.version_key, e.version_key)
        JOIN note_versions c ON c.note_id = e.note_id AND c.unit = 'body' AND c.version_key = e.version_key
       WHERE e.note_id = ${noteId}::uuid AND e.version_key = ANY(${[...keys]}::text[]) AND cardinality(e.parent_keys) = 1 AND e.parent_by = 'hash'
         AND (COALESCE(o.clock_wall, 0), COALESCE(o.clock_counter, 0)) < (COALESCE(c.clock_wall, 0), COALESCE(c.clock_counter, 0))) AS found`.execute(db)).rows[0]!.found;
}

type Writer = { origin: string; seq: number };
type Side = { writer: Writer; text: string };
/** One version as a side of a merge: its text and who wrote it. */
type Held = Side & { key: string };
/** How several writers' texts over `base` become one, the side that wins a conflict first (services/noteMerge). */
type Combine = (base: string, sides: Side[]) => BodyMerge | Promise<BodyMerge>;
/** What merging by history gives: the merge and the text of the version all the sides come from, or why there is none. */
type ByHistory = { merge: BodyMerge; base: string } | { reason: Unreplayable | "bases_conflict" };
type Found = { text: string } | { reason: Unreplayable | "bases_conflict" };

/** These versions in one stamp order, newest first: the order views take heads in. */
async function sidesOf(noteId: string, keys: readonly string[]): Promise<Held[] | null> {
  const rows = (await sql<{ key: string; text: string; wall: string | null; counter: number | null }>`
    SELECT v.version_key AS key, b.content AS text, v.clock_wall AS wall, v.clock_counter AS counter FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.version_key = ANY(${[...keys]}::text[])`.execute(db)).rows;
  if (rows.length !== keys.length) return null;
  return rows.map((r) => {
    const by = writeOf(r);
    return { key: r.key, text: r.text, writer: { origin: by.origin, seq: by.seq }, stamp: { ...by, author: "", device: "" } };
  }).sort((a, b) => compareStamps(b.stamp, a.stamp)).map(({ stamp: _order, ...side }) => side);
}

/** Merge versions of a note's text over the history they share. Where all of them fork from one version, at once over it. Where two of them share more
 *  than all of them do (three nodes, some of which already merged), one after another, each over what it shares with those taken before it. A common
 *  version that is itself several (two nodes wrote over the same merge) is those merged the same way: the text both writers were shown. */
async function mergeKeys(noteId: string, graph: ReadonlyMap<string, Node>, sides: readonly Held[], combine: Combine,
  /** the common texts already worked out in this merge: crossed merges share them, again and again at every level */
  known = new Map<string, Promise<Found>>()): Promise<ByHistory> {
  /** the text the groups have in common; strictly older than them, so this ends */
  const commonText = (keys: string[] | Unreplayable): Promise<Found> => {
    if (typeof keys === "string") return Promise.resolve({ reason: keys });
    const name = keys.join(" ");
    let found = known.get(name);
    if (!found) {
      known.set(name, Promise.resolve({ reason: "chain_broken" })); // newestCommon names no version in a ring; this stops a missed one from recursing
      known.set(name, found = workOut(keys));
    }
    return found;
  };
  const workOut = async (keys: readonly string[]): Promise<Found> => {
    if (keys.length === 1) {
      const version = await versionText(noteId, keys[0]!);
      return version ? { text: version.text } : { reason: "chain_broken" };
    }
    const of = await sidesOf(noteId, keys);
    if (!of) return { reason: "chain_broken" };
    const made = await mergeKeys(noteId, graph, of, combine, known);
    if ("reason" in made) return made;
    return made.merge.clean ? { text: made.merge.merged } : { reason: "bases_conflict" };
  };
  const all = await newestCommon(noteId, graph, sides.map((s) => [s.key]));
  const base = await commonText(all);
  if ("reason" in base) return base;

  const steps: Array<{ keys: string[]; text: string; side: Held }> = [];
  for (let i = 1; i < sides.length; i++) {
    const keys = sides.length === 2 ? all : await newestCommon(noteId, graph, [sides.filter((_, before) => before < i).map((s) => s.key), [sides[i]!.key]]);
    const found = sides.length === 2 ? base : await commonText(keys);
    if ("reason" in found) return found;
    steps.push({ keys: keys as string[], text: found.text, side: sides[i]! });
  }
  if (steps.every((step) => step.keys.join() === (all as string[]).join())) {
    return { merge: await combine(base.text, [...sides]), base: base.text };
  }
  let merge: BodyMerge = { merged: sides[0]!.text, clean: true, conflicts: [] };
  for (const { text, side } of steps) {
    const next = await combine(text, [{ writer: sides[0]!.writer, text: merge.merged }, side]);
    merge = { merged: next.merged, clean: merge.clean && next.clean, conflicts: [...merge.conflicts, ...next.conflicts], moveNotes: [...merge.moveNotes ?? [], ...next.moveNotes ?? []] };
  }
  return { merge, base: base.text };
}

/** `heads` merged by walking back through the history of each, merges included, or why this node cannot: a history it does not hold whole, a version the
 *  server merged without saying with what, a guessed parent, more versions than the replay's budget, or a text `combine` cannot merge. */
export async function mergeByHistory(noteId: string, heads: ReadonlyArray<HeadWrite>, combine: Combine,
  /** Follow a partial hold (spine/bodyParents.ts). For a person choosing between versions: an older common version repeats words at worst. Not for a view,
   *  which must not show a paragraph twice. */
  { partialHolds = false }: { partialHolds?: boolean } = {}): Promise<ByHistory> {
  const tips: string[] = [];
  for (const head of heads) {
    const key = await versionOfWrite(noteId, head);
    if (key === null) return { reason: "chain_broken" };
    tips.push(key);
  }
  const sides = await sidesOf(noteId, [...new Set(tips)]);
  if (!sides || sides.length !== tips.length) return { reason: "chain_broken" };
  return mergeKeys(noteId, await graphOf(noteId, tips, 2 * REPLAY_BUDGET.steps, partialHolds), sides, combine);
}
