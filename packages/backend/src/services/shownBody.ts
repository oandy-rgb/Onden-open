// What a note SHOWS of its body (decision docs/decisions/sync-merge-is-join.md point 4, migration 255): the one answer every reader of a note's text goes through.
//
// The body unit is what syncs: content_nodes.markdown is its winning head, the other heads wait in sync_stamp_heads (a set of heads: a join). Two devices that
// changed different paragraphs of a note each hold both heads after an exchange. What the note shows then is worked out from those heads alone, the same on
// every node (spine/stampedMerge/body.ts shownBodyOf: the heads in stamp order, merged by `mergeBody` from the base they name), and stored as a DERIVED
// projection in note_shown_bodies, never as a write: no stamp, no event, no version, never read by a change bundle or a snapshot. A person's next save of the
// shown text is an ordinary write (services/nodeUpdate.ts reads the shown text as the body it replaces): the heads whose words were in it end, and the row
// goes with them; a head whose words were not stays, and the row is worked out again (spine/stampedMerge/README 「一次存檔結束哪些版本」).
//
//   one head (or heads with one text)    no row: the note shows content_nodes.markdown.
//   heads that name one base held here   kind 'merged' (clean) or 'conflict' (a paragraph both changed: the newer side's text there).
//   no base both were written from       kind 'needs-decision': the newer head's text (content_nodes.markdown), unmerged.
// 'conflict' and 'needs-decision' are conflicts; 'merged' is not (a list of notes with two versions leaves a body whose row is 'merged' out).
//
// Contract:
//   refreshShownBodies(ws, noteIds?, mode)  the ONE writer: works each note's row out again from its body unit (every note of the workspace without noteIds;
//                                      a note that is not here is left out, of the answer too, whichever way it was named);
//                                      mode "changed": writes and answers only the rows that come out different), and
//                                      keeps each merged text as a blob (the base of the next writes made over it); a pure function of the unit and the texts
//                                      held, so a second run writes the same rows and dropping them all and running it again gives the same rows byte for byte.
//                                      EVERY path that changes a note's body heads calls it in its transaction, or deletes those heads (the foreign key takes
//                                      the row): today a change bundle (receivedDerivation.ts), a snapshot join (stampedJoin.ts finishJoin) and a person's write
//                                      (ends the heads). No write of a unit, ever (guard shownBodyNeverTravels).
//   shownBodiesOf(ws, noteIds)         → Map<id, text> the projection of the notes that have one, for a reader that holds ids and their stored bodies.
//   shownBlocksOf(ws, id)              → { markdown, anchors } the text the note shows and where its valid anchors stand on it, for a reader that finds a
//                                      paragraph by its anchor (task lines, paragraph rows, a paragraph moved out, an AI reply, a deck's pages, an export's ^ids).
//   shownNoteBlocks(ws, id)            → { markdown, blocks } the same, cut into paragraphs (parseBlocks).
//   shownBodyKinds(ws, noteIds?)       → Map<id, kind> which notes have a projection and of which kind (every note of the workspace without noteIds):
//                                      the list of notes with two versions leaves a 'merged' body out (services/noteConflicts.ts).
//   shownOverStored(ws, id)            → { shown, stored } when the note shows another text than its stored body, else null.
//   anchorsOnShownBody (internal)      the anchors of the shown text (mergeAnchors); null when the heads held now do not give `shown` back.
//   anchorsForSaveOver(ws, id, shown, stored) → where a save that ends the heads takes the anchors it moves from: placed on the shown text, or (when they
//                                      cannot be placed there) the stored body's own, when those hold every anchor any head holds; otherwise it refuses
//                                      (ShownViewUnplaceable, 409 `shown_view_unplaceable`): never an empty set that would lose every anchor.
//   shownMarkdownSql(alias)            (shownBodySql.ts) the same as a column expression, for a reader that selects notes (`${SHOWN_MARKDOWN_OF_N} AS markdown`).
//
// Example: const text = (await shownBodiesOf(ws, [id])).get(id) ?? stored;  // what the editor loads, what search and links read
//
// Which reader reads which text: stampedMerge/README 「內文的頭合起來是檢視」 (誰讀哪一份); the files that read the stored body itself, each with its
// reason, are guards/shownBodyNeverTravels READS_THE_UNIT.
import { isDeepStrictEqual } from "node:util";
import { sql, type RawBuilder } from "kysely";
import { CodedStatusError } from "../statusError.js";
import { parseBlocks, type ParsedBlock } from "@onden/markdown";
import { db } from "../dbKysely.js";
import { sha256Hex } from "../utils.js";
import { SHOWN_MARKDOWN_OF_N } from "./shownBodySql.js";
import { anchorsOfVersion, bodyBaseHashOf, compareStamps, readUnit, resolveBodyAnchors, shownHeadsOf, type AnchorFact } from "../spine/stampedMerge/index.js";
import { deriveChangeSet, listNoteAnchors, moveAnchorFacts } from "./blockAnchors/index.js";
import { commonBaseOf, mergeHeads } from "./noteMerge/index.js";
import { putBlob } from "./blobs.js";
import { linkShownText } from "../spine/historyLayer.js";
import { noteViewMerge } from "./bodyShadow/index.js";
import { notesWithIds } from "./wikilinkEdges.js";
import type { MoveNote } from "@onden/contract";

type ShownBodyKind = "merged" | "conflict" | "needs-decision";

export { shownMarkdownSql } from "./shownBodySql.js";

/** SQL true when the note aliased `n` says `needle` (lower-cased) in its stored body or in the text it shows (another head's paragraphs
 *  merged in: a file only those paragraphs name is still named). */
export function bodyOrShownContainsSql(needle: RawBuilder<string>): RawBuilder<boolean> {
  return sql<boolean>`(strpos(lower(coalesce(n.markdown, '')), ${needle}) > 0
    OR strpos(lower(coalesce(${sql.raw(SHOWN_MARKDOWN_OF_N)}, '')), ${needle}) > 0)`;
}

/** Which of `noteIds` (every note of the workspace when left out) have a projection, and of which kind. A note left out has one head (or heads with one text). */
export async function shownBodyKinds(workspaceId: string, noteIds?: readonly string[]): Promise<Map<string, ShownBodyKind>> {
  if (noteIds && noteIds.length === 0) return new Map();
  let query = db.selectFrom("note_shown_bodies").select(["node_id", "kind"]).where("workspace_id", "=", workspaceId);
  if (noteIds) query = query.where("node_id", "in", [...new Set(noteIds)]);
  const rows = await query.execute();
  return new Map(rows.map((r) => [r.node_id, r.kind as ShownBodyKind] as const));
}

/** The same of every note of the workspace that shows a merge with some. */
export async function moveNotesOfViews(workspaceId: string): Promise<Array<{ note_id: string; notes: MoveNote[] }>> {
  return (await sql<{ note_id: string; notes: MoveNote[] }>`
    SELECT node_id::text AS note_id, move_notes AS notes FROM note_shown_bodies WHERE workspace_id = ${workspaceId}::uuid AND move_notes IS NOT NULL
     ORDER BY node_id`.execute(db)).rows;
}

/** What the merge the note shows did not do as one of its versions had it (services/moveNotes.ts); empty for a note that shows its stored body. */
export async function moveNotesOfView(noteId: string): Promise<MoveNote[]> {
  const row = await db.selectFrom("note_shown_bodies").select(["move_notes"]).where("node_id", "=", noteId).executeTakeFirst();
  return (row?.move_notes ?? []) as MoveNote[];
}

/** The projection of each of `noteIds` that has one: what it shows while its body holds two heads. A note left out shows its stored body (the caller holds
 *  it: `shown.get(id) ?? markdown`). */
export async function shownBodiesOf(workspaceId: string, noteIds: readonly string[]): Promise<Map<string, string>> {
  if (noteIds.length === 0) return new Map();
  const rows = await db.selectFrom("note_shown_bodies").select(["node_id", "markdown"]).where("workspace_id", "=", workspaceId)
    .where("node_id", "in", [...new Set(noteIds)]).execute();
  return new Map(rows.map((r) => [r.node_id, r.markdown] as const));
}

/** The text whose SHA-256 hex is `hash`, from what this node holds: a head's text, or a stored text (blobs: every text this node wrote, took by bundle, held
 *  before a bundle replaced it (services/receivedDerivation.ts), or showed as a merge (refreshShownBodies stores it, so the next round of writes made over it
 *  finds it); kept while a body head names it, maintenance/prune.ts). null when none is held. Never the projection's own row: the row is what this works out,
 *  so reading it would make the projection depend on the last projection, not only on the unit. No gate on whose text it is: a merge's result is made of
 *  lines of the heads, never of the base's own lines (a line only the base has is one both sides dropped), so naming another note's text as a base shows
 *  nothing of it. Not scoped to a workspace either: a sender learns at most whether this node holds some text it names (whether the note merged), never the
 *  text (stampedMerge/README 「內文的頭合起來是檢視」). Nor does the text go anywhere because a head names it: a base is sent on (a snapshot, a change bundle)
 *  only when this node ties it to the note (spine/historyLayer.ts TIED TO ITS NOTE). */
async function baseTextOf(hash: string, held: readonly string[]): Promise<string | null> {
  for (const t of held) if (sha256Hex(t) === hash) return t;
  const stored = await db.selectFrom("blobs").select(["content"]).where("hash", "=", hash).executeTakeFirst();
  return stored && sha256Hex(stored.content) === hash ? stored.content : null;
}

/** For each body version held beside the stored body, by its text: the newest text it and the stored body are PROVED to both come from, or null when this
 *  node cannot prove one (noteMerge/index.ts commonBaseOf). */
export async function bodyBasesOf(workspaceId: string, noteId: string): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  const [stored, ...others] = unit ? shownHeadsOf(unit) : [];
  for (const other of others) {
    out.set(other.value as string, await commonBaseOf(noteId, [stored!, other], baseTextOf));
  }
  return out;
}

/** The notes whose row may need working out again when no ids are given: every note with another head of its body, and every note with a row. */
async function notesToRefresh(workspaceId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    SELECT h.row_key AS id FROM sync_stamp_heads h WHERE h.workspace_id = ${workspaceId}::uuid AND h.table_name = 'content_nodes' AND h.field = 'body'
     UNION SELECT sb.node_id::text FROM note_shown_bodies sb WHERE sb.workspace_id = ${workspaceId}::uuid`.execute(db);
  return rows.rows.map((r) => r.id);
}

/** Those of `noteIds` whose note is here, each once, in id order. A note deleted for good can keep versions of its body (what its deleter had not seen, for the
 *  rescue list): it shows nothing, and a row or a base tied to it has no note to hang on. */
async function notesHeld(workspaceId: string, noteIds: readonly string[]): Promise<string[]> {
  if (noteIds.length === 0) return [];
  const rows = await db.selectFrom(notesWithIds(noteIds).as("n")).select(["n.id"]).where("n.workspace_id", "=", workspaceId).execute();
  return rows.map((r) => r.id).sort();
}

/**
 * Work the projection of `noteIds` (every note of the workspace when left out) out again from their body units, and store it: a row for a note whose heads hold
 * more than one text. It never deletes one: a row hangs on one of the heads it was made from, and any change of a unit's heads (a merge stores them again, a
 * person's write ends them) deletes the heads and, by the foreign key, the row, before this runs. So a note whose heads now hold one text has no row already.
 * A late base, the versions a view is traced through, or another merge rule change what the same heads show without replacing them: "changed" mode is for
 * those, and writes and returns only the notes whose row comes out different (run again, nothing).
 * Otherwise returns what each note given shows. In the caller's transaction.
 */
export async function refreshShownBodies(workspaceId: string, noteIds?: readonly string[], mode: "all" | "changed" = "all"): Promise<Map<string, WorkedOut>> {
  const ids = await notesHeld(workspaceId, noteIds ?? await notesToRefresh(workspaceId));
  const out = new Map<string, WorkedOut>();
  for (const id of ids) {
    const shown = await workOut(workspaceId, id);
    if (mode === "changed" && (!shown.row || await rowHolds(id, shown.text, shown.row))) continue;
    out.set(id, shown);
    if (shown.row === null) continue;
    // the shown text is a text this node holds from now on: a person who edits it writes `meta.base` = its hash, and every node that merges that write with
    // another one made over the same view finds it here (baseTextOf). Every node works the same text out of the same heads, so each holds it; a blob is
    // content-addressed and no unit, no stamp, never a write. Tied to the note here, so this node may send it as the base of those writes (spine/historyLayer.ts TIED TO ITS NOTE)
    const shownHash = await putBlob(shown.text);
    await linkShownText(workspaceId, id, shownHash);
    const values = { node_id: id, workspace_id: workspaceId, markdown: shown.text, kind: shown.row.kind, head_row: id,
      head_origin: shown.row.head.origin, head_seq: String(shown.row.head.seq), head_content_hash: shown.row.head.contentHash,
      move_notes: shown.row.moveNotes ? JSON.stringify(shown.row.moveNotes) : null };
    await db.insertInto("note_shown_bodies").values(values).onConflict((oc) => oc.column("node_id").doUpdateSet({
      markdown: values.markdown, kind: values.kind, head_origin: values.head_origin, head_seq: values.head_seq, head_content_hash: values.head_content_hash, move_notes: values.move_notes,
    })).execute();
    // counted beside it, compared later (the shadow mode); a view that did not merge the heads has no merged text to compare with
    const { kind, of } = shown.row;
    await noteViewMerge(id, { ...of, shownHash: kind === "needs-decision" ? null : shownHash, conflict: kind === "conflict" });
  }
  return out;
}

/** Whether the note's stored row is already this one. */
async function rowHolds(noteId: string, text: string, row: NonNullable<WorkedOut["row"]>): Promise<boolean> {
  const held = await db.selectFrom("note_shown_bodies").select(["markdown", "kind", "head_origin", "head_seq", "head_content_hash", "move_notes"]).where("node_id", "=", noteId).executeTakeFirst();
  return !!held && held.markdown === text && held.kind === row.kind && held.head_origin === row.head.origin && String(held.head_seq) === String(row.head.seq)
    && held.head_content_hash === row.head.contentHash && isDeepStrictEqual(held.move_notes, row.moveNotes ?? null);
}

/** What one note shows and, when it has a row, what the row holds. */
type WorkedOut = { text: string; row: { kind: ShownBodyKind; head: { origin: string; seq: number; contentHash: string }; of: ShownOf; moveNotes?: MoveNote[] } | null };
/** The heads the text was made of, as noteViewMerge takes them. */
type ShownOf = Pick<Parameters<typeof noteViewMerge>[1], "heads" | "baseHash" | "headHash">;

async function workOut(workspaceId: string, noteId: string): Promise<WorkedOut> {
  const unit = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  if (!unit) return { text: "", row: null };
  // the winning head's text is the stored body
  const stored = typeof unit[0]?.value === "string" ? unit[0].value : "";
  const heads = shownHeadsOf(unit);
  if (new Set(heads.map((h) => h.value as string)).size < 2) return { text: stored, row: null };
  const baseHash = bodyBaseHashOf(heads);
  const { resolution: r, moveNotes } = await mergeHeads(noteId, unit, baseTextOf);
  if (r.kind === "single") return { text: r.text, row: null };
  // the row hangs on one of the other heads (the winner has no row there): the first of them, by the order the unit holds them
  const other = heads[1]!;
  const stamp = await db.selectFrom("sync_stamp_heads").select(["content_hash"]).where("workspace_id", "=", workspaceId).where("table_name", "=", "content_nodes")
    .where("row_key", "=", noteId).where("field", "=", "body").where("origin", "=", other.stamp.origin).where("seq", "=", String(other.stamp.seq)).orderBy("content_hash").executeTakeFirst();
  // a head this node holds only as the winner's twin is no row of sync_stamp_heads: nothing to hang a row on, and nothing else to show
  if (!stamp) return { text: stored, row: null };
  // one head per text, the oldest stamp's: the writes resolveBody merges
  const written = new Map([...heads].sort((a, b) => compareStamps(b.stamp, a.stamp)).map((h) => [h.value as string, h.stamp] as const));
  const of = {
    baseHash, headHash: sha256Hex(stored), heads: [...written].map(([text, s]) => ({ origin: s.origin, seq: s.seq, hash: sha256Hex(text) })),
  };
  return { text: r.text, row: { kind: r.kind, head: { origin: other.stamp.origin, seq: other.stamp.seq, contentHash: stamp.content_hash }, of, moveNotes } };
}

/**
 * The anchors of `shown` (the text the note shows now, its heads merged): each head's anchors (the anchors unit's head measured on that head's text,
 * anchorsOfVersion) carried onto it by the merge core's one rule (resolveBodyAnchors → mergeAnchors; stampedMerge/README 「2b-2b 可以沿用的」). When the heads
 * did not merge (no base), the newer head's own anchors. Read by a person's save over a merged
 * view (anchorsForSaveOver), which moves them on with the edit and so writes them with the anchors unit. Pure over what is held; nothing is written here.
 * null when they cannot be worked out: no body or anchors unit, or the heads and base held now give another text than `shown` (a projection made before
 * a base was lost, or before one arrived). Never an empty set in its place: a caller that wrote [] would lose every anchor of the note.
 */
async function anchorsOnShownBody(workspaceId: string, noteId: string, shown: string): Promise<AnchorFact[] | null> {
  const body = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  const places = await readUnit(workspaceId, { table: "note_anchor_places", row: noteId, field: "places" });
  if (!body || !places) return null;
  const heads = shownHeadsOf(body);
  const { resolution, base: baseText } = await mergeHeads(noteId, heads, baseTextOf);
  const anchorsOf = (text: string) => anchorsOfVersion(places, sha256Hex(text), text.length);
  const r = resolveBodyAnchors(heads, baseText === null ? null : { text: baseText, anchors: anchorsOf(baseText) }, resolution, (c) => anchorsOf(c.value as string), moveAnchorFacts);
  // the same heads and base as the projection, so the same text; a projection made before a base arrived is worked out again by the next merge
  return r.text === shown ? r.anchors : null;
}

/** A save over a merged view whose anchors can be placed neither on the shown text nor, without losing one, from the stored body: refused, nothing written. */
class ShownViewUnplaceable extends CodedStatusError {
  constructor() { super(409, "shown_view_unplaceable", "the paragraphs of this note could not be found on the text it shows; nothing was saved"); }
}

/** Where a save over a merged view takes the anchors it moves with its edit (applyBodyChange):
 *    { placed }        on the shown text (anchorsOnShownBody), moved from there with the edit made on it;
 *    { fromStored }    they cannot be placed there (anchorsOnShownBody null), and the stored body's valid anchors hold every anchor valid on any head: they
 *                      move from the stored body to the saved text by its line diff (deriveChangeSet), as a save did before merged views, losing none.
 *  Otherwise ShownViewUnplaceable: an anchor only another head holds would be lost (its paragraph row hidden, a task line's task sent to the trash).
 *  Called while the heads still stand (before the save ends them), under the save's lock. */
export async function anchorsForSaveOver(workspaceId: string, noteId: string, shown: string): Promise<{ placed: AnchorFact[] } | { fromStored: true }> {
  const placed = await anchorsOnShownBody(workspaceId, noteId, shown);
  if (placed !== null) return { placed };
  const places = await readUnit(workspaceId, { table: "note_anchor_places", row: noteId, field: "places" });
  const body = await readUnit(workspaceId, { table: "content_nodes", row: noteId, field: "body" });
  const onHeads = new Set<string>();
  if (places && body) {
    for (const h of shownHeadsOf(body)) {
      const text = h.value as string;
      for (const f of anchorsOfVersion(places, sha256Hex(text), text.length)) if (f.status === "valid") onHeads.add(f.anchorId);
    }
  }
  const stored = new Set((await listNoteAnchors(workspaceId, noteId)).filter((a) => a.status === "valid").map((a) => a.anchorId));
  if ([...onHeads].every((id) => stored.has(id))) return { fromStored: true };
  throw new ShownViewUnplaceable();
}

/** The text one note shows now: its projection while its body holds two heads, else its stored body; null when the note does not exist. Reads only.
 *  What a derivation that runs after the save that queued it reads (services/nodes.ts syncQueuedNodeAttributes). */
export async function shownTextOf(workspaceId: string, noteId: string): Promise<string | null> {
  const note = await db.selectFrom(notesWithIds([noteId]).as("n")).select(["n.markdown"]).where("n.workspace_id", "=", workspaceId).executeTakeFirst();
  if (!note) return null;
  return (await shownBodiesOf(workspaceId, [noteId])).get(noteId) ?? note.markdown ?? "";
}

/** The text a note shows and its stored body, when the two differ (a merged or conflict view that is not the winning head); null when the note shows its
 *  stored body or does not exist. What keeping the shown version writes (services/noteConflicts.ts). Reads only. */
export async function shownOverStored(workspaceId: string, noteId: string): Promise<{ shown: string; stored: string } | null> {
  const note = await db.selectFrom(notesWithIds([noteId]).as("n")).select(["n.markdown"]).where("n.workspace_id", "=", workspaceId).executeTakeFirst();
  if (!note) return null;
  const stored = note.markdown ?? "";
  const shown = (await shownBodiesOf(workspaceId, [noteId])).get(noteId);
  return shown === undefined || shown === stored ? null : { shown, stored };
}

/** A valid anchor where it stands on the text a note shows: what starts a paragraph there (parseBlocks reads `from`). */
export type ShownAnchor = { id: string; from: number; to: number };
/** What a note shows and where its valid anchors stand on that text: the one answer for every reader that finds a paragraph of a note by its anchor (a task
 *  line, a paragraph row's display, a paragraph moved out, an AI reply under a paragraph, a deck's pages).
 *    no projection, or one whose text is the stored body   the stored body and its anchor rows (they were measured on it);
 *    a merged view                                         the shown text and the anchors carried onto it (anchorsOnShownBody: the merge core's mergeAnchors);
 *                                                          when they cannot be placed there, the stored body's carried by its line diff (deriveChangeSet).
 *  In the anchor rows' order (listNoteAnchors: created_at, anchor_id), so parseBlocks picks the same anchor for a start as it does on the stored body.
 *  null when the note does not exist. Reads only. */
export async function shownBlocksOf(workspaceId: string, noteId: string): Promise<{ markdown: string; anchors: ShownAnchor[] } | null> {
  // the stored row through the one by-key read of notes (wikilinkEdges.ts notesWithIds), as receivedDerivation.ts reads them
  const note = await db.selectFrom(notesWithIds([noteId]).as("n")).select(["n.markdown"]).where("n.workspace_id", "=", workspaceId).executeTakeFirst();
  if (!note) return null;
  const stored = note.markdown ?? "";
  const shown = (await shownBodiesOf(workspaceId, [noteId])).get(noteId) ?? stored;
  const rows = await listNoteAnchors(workspaceId, noteId);
  if (shown === stored) {
    return { markdown: stored, anchors: rows.filter((a) => a.status === "valid").map((a) => ({ id: a.anchorId, from: a.span.from, to: a.span.to })) };
  }
  const order = new Map(rows.map((a, i) => [a.anchorId, i] as const));
  const onShown = await anchorsOnShownBody(workspaceId, noteId, shown);
  if (onShown === null) {
    // they cannot be placed on the shown text: the stored body's valid anchors carried onto it by its line diff (deriveChangeSet), as a save did before merged
    // views; one whose paragraph is not in the shown text is left out. Never no anchors at all: the paragraph rows derived from this would all hide.
    const change = deriveChangeSet(stored, shown);
    return {
      markdown: shown,
      anchors: rows.filter((a) => a.status === "valid").map((a) => ({ id: a.anchorId, from: change.mapPos(a.span.from, 1), to: change.mapPos(a.span.to, -1) }))
        .filter((a) => a.to > a.from),
    };
  }
  const placed = onShown.filter((f) => f.status === "valid")
    .sort((x, y) => (order.get(x.anchorId) ?? Infinity) - (order.get(y.anchorId) ?? Infinity) || (x.anchorId < y.anchorId ? -1 : 1));
  return { markdown: shown, anchors: placed.map((f) => ({ id: f.anchorId, from: f.from, to: f.to })) };
}

/** The paragraphs of the text a note shows, each with the anchor that starts it (parseBlocks over shownBlocksOf): what a write that finds a paragraph by its
 *  anchor reads, and the base it saves over (`markdown`). null when the note does not exist. Reads only. */
export async function shownNoteBlocks(workspaceId: string, noteId: string): Promise<{ markdown: string; blocks: ParsedBlock[] } | null> {
  const view = await shownBlocksOf(workspaceId, noteId);
  return view && { markdown: view.markdown, blocks: parseBlocks(view.markdown, view.anchors) };
}
