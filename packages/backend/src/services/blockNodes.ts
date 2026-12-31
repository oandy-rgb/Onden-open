// Block nodes (docs/architecture/block-nodes.md): blocks of a note upgraded
// to nodes by `{tags}` at their end. The note's text is the source; the
// block_nodes rows follow it on every save, in the writing transaction.
//
//   syncBlockNodes after the body is written (every body change, including
//                  undo and import): the rows, their parents and their own
//                  tags follow the text; each structural change is an event.
//
// A block's identity is its anchor (the anchor table, services/blockAnchors): `block_nodes.block_ref` IS the anchor's
// id and the text carries no `^id`. applyBodyChange moves the note's anchors first; here a block that has `{…}` and
// no anchor at its start gets one (the id the row is then known by), so the same text keeps the same row — and its
// tasks, schedule and links — through every edit, move or undo.
//
// A block node whose `{…}` is gone is hidden, not deleted: its data
// stays for when the text brings it back (doc: 已決定 1), which is also what
// makes undo exact. Rows go only with their note (FK cascade on purge).

import { randomUUID } from "node:crypto";
import { trailingBlockId, blocksParsable, parseBlocks, type ParsedBlock, cutToUnits, derivedIdName, isUuid } from "@onden/markdown";
import { event, q } from "../db.js";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { readableScopeSql } from "./readPolicy.js";
import { LISTED_NODE_SQL } from "../spine/reservedNodes.js";
import { eventActorType, type ActorCtx } from "../types.js";
import { descendantsOf, memberTagIds, tagIdForWrittenName } from "./tagHierarchy.js";
import { pageOf, pageSql, type PageInput } from "./paging.js";
import type { Page } from "@onden/contract";
import { log } from "../logger.js";
import { withSavepoint } from "../db.js";
import { trashNode } from "./nodeTrash.js";
import { AuthorityError } from "../spine/authority.js";
import { TASK_TAG_NAME } from "../spine/taskIdentity.js";
import { systemJobOf } from "../spine/systemJobs.js";
import { taskSeam, type TaskLine } from "./taskSeam.js";
import { lineIsTask, writtenTagName } from "./lineWordRules.js";
import { reviewSeam } from "./reviewSeam.js";
import { insertAnchors, listNoteAnchors, takeBackStrandedAnchors } from "./blockAnchors/index.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { presentNoteIdSql } from "../spine/taskIdentity.js";
import { derivedId } from "./derivedIds.js";

/** How a block is named outside this database: its note and its id in that note's text. */
export async function blockAddresses(workspaceId: string, blockIds: string[]): Promise<Map<string, { noteId: string; ref: string }>> {
  if (!blockIds.length) return new Map();
  const rows = await db.selectFrom("block_nodes").select(["id", "note_id", "block_ref"]).where("workspace_id", "=", workspaceId).where("id", "in", blockIds).execute();
  return new Map(rows.map((r) => [r.id, { noteId: r.note_id, ref: r.block_ref }]));
}

/** The block of note `noteId` whose id in the text is `ref`; null when the note has none. */
export async function blockIdOfRef(noteId: string, ref: string): Promise<string | null> {
  return (await db.selectFrom("block_nodes").select("id").where("note_id", "=", noteId).where("block_ref", "=", ref).executeTakeFirst())?.id ?? null;
}

/** What the text cache keeps of a block (a display index, not the source). */
const TEXT_CACHE_MAX = 4000;

type Row = {
  id: string; block_ref: string; parent_block_id: string | null; kind: string;
  label: string; text_cache: string; hidden: boolean; tag_ids: string[]; detached_note_id: string | null;
  tags_matched: TagMatch | null;
};

/** The names a paragraph's `{…}` said and the tags it carried the last time they were known to answer each other (block_nodes.tags_matched: this node's
 *  own, carried by no snapshot or bundle). Written by a save here, when the paragraph is first received, and, where there is none, before a tag it
 *  carries is renamed or merged; `carriedTags` reads it. */
type TagMatch = { words: string[]; tags: string[] };
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
/** The tag names a `{…}` holds: its words as written, less the task and review modules' own reserved words (which never resolve to a tag). */
const namesOf = (words: readonly string[]): string[] => [...new Set(words.map(writtenTagName))];

/** The REPLICATED half of the note's block_nodes following `markdown` (as stored): the anchors a block needs, the rows that are made, their own tags,
 *  the task lines and review marks, the tags a block save made and dropped, and the events. Call in the writing transaction, after the body UPDATE;
 *  `eventId` is the body change's event. The display columns are NOT written here: the caller runs services/bodyDerivation.ts deriveFromBody after it
 *  (the one function a node that takes this note by bundle runs too), passing `retagged` on, on the returned `body` (not `markdown`: see storedBodyToDerive) — and
 *  everything else that follows the saved text (the backup, the search index) takes that body too. Never run for a note taken by bundle: what it writes
 *  is replicated, so the writer's node already wrote it and the bundle carried it (a second task for one `- [ ] x {task}` line otherwise). */
export async function syncBlockNodes(change: {
  workspaceId: string; noteId: string; markdown: string; actor: ActorCtx; eventId: string;
  /** Pairs of anchors two devices minted for one paragraph apart, read before this save settled the anchors unit (stampedMerge concurrentTwinAnchors; A43). */
  twinAnchors: ReadonlyArray<readonly [string, string]>;
}): Promise<{ retagged: ReadonlySet<string>; body: string }> {
  const { workspaceId, noteId, markdown, actor, eventId, twinAnchors } = change;
  const none = { retagged: new Set<string>(), body: markdown };
  // Too long to read: the block nodes stay as they are (BLOCK_PARSE_MAX) —
  // never silently: logged here; the editor shows the note is too long (B2).
  if (!blocksParsable(markdown)) {
    if (markdown.includes("{") || markdown.includes("^")) {
      log.warn("blocks", "note too long for block nodes; left as they are", { workspaceId, noteId, length: markdown.length });
    }
    return none;
  }
  // The text of a paragraph a child note of this one holds in the trash is back (its move out was undone): first,
  // its anchor and row come back to it.
  await takeBackStrandedAnchors(workspaceId, noteId, markdown);
  const rows = (await q<Row>(
    `SELECT b.id, b.block_ref, b.parent_block_id, b.kind, b.label, b.text_cache, b.tags_matched, b.hidden_at IS NOT NULL AS hidden, ${presentNoteIdSql("b.detached_note_id")}::text AS detached_note_id,
            coalesce(array_agg(t.tag_id ORDER BY t.tag_id) FILTER (WHERE t.tag_id IS NOT NULL), '{}') AS tag_ids
       FROM block_nodes b LEFT JOIN block_node_tags t ON t.block_node_id = b.id
      WHERE b.workspace_id = $1 AND b.note_id = $2
      GROUP BY b.id`, [workspaceId, noteId],
  )).rows;
  if (rows.length === 0 && !/[{｛^]/.test(markdown)) return none;

  // A block with `{…}` is a block node, known by its anchor: the valid anchor of this note that starts at it. One
  // that has none gets one now (a paragraph just tagged, an import, an undo). An anchor that is `maybe` or `lost`
  // and points at this block (its candidate) keeps its row in 找不到的段落 — no second row (and no second review card)
  // is made for the same text; the person confirms it. An id repeated by two blocks counts once.
  const stored = await listNoteAnchors(workspaceId, noteId);
  const all = parseBlocks(markdown, stored.filter((a) => a.status === "valid").map((a) => ({ id: a.anchorId, from: a.span.from })));
  const candidateStarts = new Set(stored.filter((a) => a.status !== "valid" && a.candidate).map((a) => startOf(markdown, a.candidate!.from)));
  // An anchor another note's row already answers to (a paragraph standing alone as a note moved it into that note's first
  // block) is not this block's identity: anchor_id is 1:1, so the block gets an anchor of its own.
  const refs = all.flatMap((b) => (b.ref ? [b.ref] : []));
  if (refs.length > 0) {
    const elsewhere = new Set((await db.selectFrom("block_nodes").select("anchor_id")
      .where("workspace_id", "=", workspaceId).where("note_id", "<>", noteId).where("anchor_id", "in", refs).execute()).map((r) => r.anchor_id));
    for (const b of all) if (b.ref && elsewhere.has(b.ref)) b.ref = null;
  }
  // every block that needs an anchor gets it in one statement (insertAnchors: the note's anchors unit is written once, not once per anchor)
  const unanchored = all.filter((b) => !b.ref && !candidateStarts.has(b.start));
  const minted = await insertAnchors(workspaceId, noteId, markdown, unanchored.map((b) => ({ from: b.start, to: b.end })), { actor, eventId }, undefined);
  unanchored.forEach((b, i) => { b.ref = minted[i]!; });
  const seen = new Set<string>();
  const parsed = all.map((b, index) => ({ b, index })).filter(({ b }) => {
    if (!b.ref || seen.has(b.ref)) return false;
    seen.add(b.ref); return true;
  });
  const byRef = new Map(rows.map((r) => [r.block_ref, r]));
  // `- [ ] … {task}`: `task` (and the tasks module tag's current name, taskSeam.lineWords) is the tasks module's word (B4), not a tag name — it is left out of
  // tag resolution so a save can never make a plain `task` tag. With the module off (or not loaded) no
  // line is a task.
  const tasks = taskSeam();
  const { taskWords, isTaskWord, isReviewWord } = await reservedWords(workspaceId);
  const linesAreTasks = tasks ? await tasks.linesAreTasks(workspaceId) : false;
  // `{review}` is the review module's own reserved word (reviewSeam.cardWords), like `{task}`: it makes the paragraph a card (its own
  // function reference, added below) and is never resolved to a tag, so a save can never make a plain `review` tag.
  const review = reviewSeam();
  const cardBlockIds: string[] = [];
  const wordlessBlockIds: string[] = [];
  const tagWords = (b: ParsedBlock): string[] => b.tags.filter((t) => !isTaskWord(t) && !isReviewWord(t));
  const carried = await carriedTags(workspaceId, parsed.flatMap(({ b }) => {
    const row = byRef.get(b.ref!);
    return row ? [{ ref: b.ref!, row, words: tagWords(b) }] : [];
  }), (t) => !isTaskWord(t) && !isReviewWord(t));
  const matched: { id: string; match: TagMatch | null }[] = [];
  // A name that got no tag (`{/}`, a system job makes none) leaves the paragraph unmatched: the next save looks its names up again.
  const matchOf = (b: ParsedBlock, tags: string[]): TagMatch | null =>
    tags.length > 0 && unread(b).every((t) => tagIds.has(t)) ? { words: namesOf(tagWords(b)), tags } : null;
  const unread = (b: ParsedBlock): string[] => tagWords(b).filter((t) => !carried.get(b.ref!)?.names.has(writtenTagName(t)));
  const tagIds = await resolveTagNames(workspaceId, noteId, parsed.flatMap(({ b }) => unread(b)), actor);
  const tagsOf = (b: ParsedBlock): string[] => [...new Set([...(carried.get(b.ref!)?.tags ?? []), ...unread(b).flatMap((t) => tagIds.get(t) ?? [])])].sort();
  const before = new Set(rows.flatMap((r) => r.tag_ids));
  const idOfIndex = new Map<number, string>();
  // Task lines (B4): a task list item carrying #task itself.
  const taskLines: TaskLine[] = [];
  // Block events are about the note: exactly its readers see them (event
  // visibility follows the target; a block's label is the note's text), and
  // undoing the note's edit is what undoes them (restore skips them as
  // unsupported in its cascade).
  const record = (type: string, blockId: string, payload: Record<string, unknown>) =>
    event(workspaceId, type, "node", noteId, { block_node_id: blockId, ...payload }, eventActorType(actor.type), actor.id, { triggeredBy: eventId });
  // Rows whose own tags changed: deriveBlockRows moves their `updated_at` with the display columns, as one UPDATE did before it was split out.
  const retagged = new Set<string>();

  // The new rows first, in ONE statement (their tags in one more): each statement that writes paragraph rows runs migration 215's statement-level triggers
  // once, so one statement per row made a first save with n tagged paragraphs cost n passes over the stamps (review of PR #1853 after the merge, N2). Their
  // ids are known before (derived from the anchor), so a row's parent, new or not, is named in document order; the foreign key is checked at the end of the statement.
  const fresh = new Map<number, { id: string; parentId: string | null; tags: string[]; text: string }>();
  for (const { b, index } of parsed) {
    const existing = byRef.get(b.ref!);
    const id = existing ? existing.id : await blockRowIdFor(workspaceId, b.ref!);
    if (!existing) fresh.set(index, { id, parentId: parentRowId(all, b, idOfIndex), tags: tagsOf(b), text: cutToUnits(markdown.slice(b.start, b.end), TEXT_CACHE_MAX) });
    idOfIndex.set(index, id);
  }
  if (fresh.size) {
    const newRows = parsed.filter(({ index }) => fresh.has(index)).map(({ b, index }) => {
      const f = fresh.get(index)!;
      const match = matchOf(b, f.tags);
      return { id: f.id, workspace_id: workspaceId, note_id: noteId, block_ref: b.ref!, anchor_id: b.ref!, parent_block_id: f.parentId, kind: b.kind, label: b.label, text_cache: f.text, tags_matched: match && JSON.stringify(match) };
    });
    // in parts of INSERT_PART_ROWS: one statement takes at most 65,535 parameters (10 a row; review of PR #1940, round 1, point 5). A part's parent is in an earlier part or its own.
    for (let at = 0; at < newRows.length; at += INSERT_PART_ROWS) await db.insertInto("block_nodes").values(newRows.slice(at, at + INSERT_PART_ROWS)).execute();
    const tagRows = [...fresh.values()].flatMap((f) => f.tags.map((tag) => ({ block_node_id: f.id, tag_id: tag, workspace_id: workspaceId })));
    for (let at = 0; at < tagRows.length; at += INSERT_PART_ROWS) await db.insertInto("block_node_tags").values(tagRows.slice(at, at + INSERT_PART_ROWS)).onConflict((oc) => oc.doNothing()).execute();
  }

  // Document order: what each row's write records, in the order of the note's blocks.
  for (const { b, index } of parsed) {
    const parentId = parentRowId(all, b, idOfIndex);
    const wantTags = tagsOf(b);
    const text = cutToUnits(markdown.slice(b.start, b.end), TEXT_CACHE_MAX);
    const existing = byRef.get(b.ref!);
    const cardWord = b.functions.includes("review") || b.tags.some(isReviewWord);
    const taskLine = lineIsTask({ checkbox: !!b.checkbox, tags: b.tags, functions: b.functions }, [...taskWords], linesAreTasks)
      ? (blockId: string) => taskLines.push({ blockId, ref: b.ref!, title: taskLineTitle(markdown, b), checked: b.checkbox!.checked, was: existing ? taskLineIn(existing.text_cache) : null }) : null;
    if (!existing) {
      // The row's id is derived from its anchor's (services/derivedIds.ts): two nodes that each make the row for the same anchor make the same row, so a merge sees one.
      const id = fresh.get(index)!.id;
      await record("BLOCK_NODE_CREATED", id, { block_ref: b.ref, kind: b.kind, label: b.label, parent_block_id: parentId, tag_ids: wantTags });
      taskLine?.(id);
      if (cardWord) cardBlockIds.push(id);
      continue;
    }
    idOfIndex.set(index, existing.id);
    const match = matchOf(b, wantTags), was = existing.tags_matched;
    if (match ? !was || !sameSet(match.words, was.words) || !sameSet(match.tags, was.tags) : was) matched.push({ id: existing.id, match });
    taskLine?.(existing.id);
    if (cardWord) cardBlockIds.push(existing.id); else wordlessBlockIds.push(existing.id);
    // The text is in this note: the paragraph is not standing alone as a note any more (taken back, or the
    // edit that moved it out was undone). Its tasks and schedule were never touched. The move itself is the
    // note's own edit event; the row's own event says it is back (`reattached`), because the paragraph counts for its tags again
    // (the sync delta re-ships the tag catalog on it, tagCatalog.blockEventTagUse).
    const reattached = existing.detached_note_id !== null;
    if (reattached) {
      await db.updateTable("block_nodes").set({ detached_note_id: null, detached_tags: null }).where("id", "=", existing.id).execute();
      retagged.add(existing.id); // taken back: its `updated_at` moves (as before the split) even when its display columns are as they were
    }
    const before = { parent_block_id: existing.parent_block_id, kind: existing.kind, tag_ids: existing.tag_ids, hidden: existing.hidden };
    const after = { parent_block_id: parentId, kind: b.kind, tag_ids: wantTags, hidden: false };
    const structural = reattached || JSON.stringify(before) !== JSON.stringify(after);
    // The display columns (parent, kind, label, text, shown) are deriveBlockRows' below: here only what is replicated, and the events.
    if (existing.tag_ids.join() !== wantTags.join()) { await setTags(workspaceId, existing.id, wantTags); retagged.add(existing.id); }
    // A text-only change is the note's own edit event; only a change of
    // place, kind, tags or presence is the block node's.
    if (structural) {
      await record(existing.hidden ? "BLOCK_NODE_RESTORED" : "BLOCK_NODE_UPDATED", existing.id, { block_ref: b.ref, before, after, ...(reattached ? { reattached: true } : {}) });
    }
  }

  const present = new Set(parsed.map(({ b }) => b.ref));
  const stillUsed = new Set(parsed.flatMap(({ b }) => tagsOf(b)));
  // A paragraph standing alone as a note (detached_note_id) has no text here by design: it stays.
  const removedRows = rows.filter((row) => !row.hidden && row.detached_note_id === null && !present.has(row.block_ref));
  const stillWritten = new Set(stored.filter((a) => a.status === "valid").map((a) => a.anchorId));
  for (const row of removedRows) {
    await record("BLOCK_NODE_REMOVED", row.id, { block_ref: row.block_ref, kept: true });
    // Its `{…}` is gone but the paragraph is still in the text (its anchor still finds it): that is "the review word was taken out".
    // A paragraph whose text is gone too keeps its reference like all of its data.
    if (stillWritten.has(row.block_ref) && !row.hidden) wordlessBlockIds.push(row.id);
  }
  await dropUnusedAutoTags(workspaceId, new Set([...before].filter((t) => !stillUsed.has(t))), actor);
  // Two anchors minted for one new paragraph on two devices (sync-stage1-remaining A43; the owner's (a), 2026-11-22): `twinAnchors` names such pairs from the heads
  // of the note's anchors unit (writes that never saw each other), read before this save settled them; a person's own removal of a line with the same words is
  // never one. The text the note showed had that paragraph ONCE: one of the two rows shown, the other hidden (two lines with the same words in two paragraphs are
  // both shown: never twins). The hidden row's task is read as one with the shown row's (spine/stampedMerge/rules/twins.ts, the same pairs);
  // this save ends the heads, so it writes the pair down with the twin task as it puts that task in the trash (blockTasks.ts): a node that never held the two
  // heads finds the pair by it.
  const rowOfAnchor = new Map(rows.map((row) => [row.block_ref, row] as const));
  const twins = new Map(twinAnchors.flatMap(([x, y]) => {
    const [rx, ry] = [rowOfAnchor.get(x), rowOfAnchor.get(y)];
    if (!rx || !ry || rx.hidden === ry.hidden || rx.detached_note_id !== null || ry.detached_note_id !== null) return [];
    const [twin, kept] = rx.hidden ? [rx, ry] : [ry, rx];
    return present.has(twin.block_ref) ? [] : [[twin.id, kept.id] as const];
  }));
  await writeTagMatches(matched); // before the task lines: syncing one can save this note again, and that save reads these
  await tasks?.syncLines({ workspaceId, noteId, actor, lines: taskLines, twins });
  // Syncing task lines may save this note again, inside this save (storedBodyToDerive says when): the caller derives from the body as stored then.
  const body = tasks && taskLines.length > 0 ? await storedBodyToDerive(workspaceId, noteId, markdown) : markdown;
  // A paragraph that says it is a card is one (its own reference, remembered as made by the word). Taking the word out takes that
  // reference away — the paragraph is no longer a card — but every person's schedule stays, so the word coming back resumes it. A
  // paragraph that is gone from the text (hidden) keeps both, and a card made another way (migration 195, a tag) is not tied to the text.
  // Creating or removing this reference is part of saving the text: it writes no event of its own.
  if (review && cardBlockIds.length > 0) await review.markCards({ workspaceId, holders: cardBlockIds.map((id) => ({ kind: "block" as const, id })), actor, via: "word" });
  if (review && wordlessBlockIds.length > 0) await review.unmarkCardsWord({ holders: wordlessBlockIds.map((id) => ({ kind: "block" as const, id })) });
  return { retagged, body };
}

/** The body a local write derives from once syncBlockNodes synced task lines: the body as stored now (`markdown`, what the write saved, if the row
 *  is gone). Syncing a task line can save the same note again inside this save (modules/tasks/lines.ts: a ticked repeating line moves on to the next
 *  occurrence and its box clears); deriving from the body the write began with would put the old line back into the rows' `text_cache`, which the
 *  next save reads as the line before it (taskLineIn), and would send the old line to the backup and the search index. In the caller's transaction. */
async function storedBodyToDerive(workspaceId: string, noteId: string, markdown: string): Promise<string> {
  const row = await db.selectFrom("content_nodes").select("markdown").where("workspace_id", "=", workspaceId).where("id", "=", noteId).executeTakeFirst();
  return row?.markdown ?? markdown;
}

/**
 * The DERIVED half of a note's paragraph rows (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.12.2: "the :162 UPDATE"): each row's parent, kind,
 * label, text and whether it is shown, as the stored body and the note's anchors give them. Its inputs are replicated state only — the body, the anchors (a row's
 * anchor is the valid anchor of this note that its `block_ref` names) and the rows themselves — and it writes no unit (none of these columns is one: dbUnits.ts
 * `fields` of block_nodes), so a node that took the note by bundle and the node that saved it hold the same columns. Called by syncBlockNodes after it wrote the
 * rows, and by a node that takes a change bundle (services/receivedDerivation.ts, through bodyDerivation.ts deriveFromBody). Never mints, inserts, tags or removes a row.
 *   shown: a row whose anchor starts a block of the text; hidden (kept, with its data) otherwise, unless it stands alone as a note (detached).
 *   A hidden row's kind, label and text are its anchor's quote's (quotedColumns).
 *   `touched`: rows whose `updated_at` moves even when no column here changes (syncBlockNodes: their own tags changed). In the caller's transaction.
 */
export async function deriveBlockRows(workspaceId: string, noteId: string, markdown: string, touched: ReadonlySet<string> | undefined,
  anchorsOnText: ReadonlyArray<{ id: string; from: number }> | undefined): Promise<void> {
  if (!blocksParsable(markdown)) return; // too long to read: the rows stay as they are (syncBlockNodes says why)
  // a paragraph whose standing note is not here (deleted for good: the column keeps its id, migration 265) reads as not standing
  const rows = (await db.selectFrom("block_nodes").select(["id", "block_ref", "parent_block_id", "kind", "label", "text_cache", "hidden_at",
    sql<string | null>`${sql.raw(presentNoteIdSql("block_nodes.detached_note_id"))}`.as("detached_note_id")])
    .where("workspace_id", "=", workspaceId).where("note_id", "=", noteId).execute()).map((r) => ({ ...r, hidden: r.hidden_at !== null }));
  if (rows.length === 0) return;
  const refs = new Set(rows.map((r) => r.block_ref));
  // Each block's anchor as syncBlockNodes gave it: of the valid anchors at its start, the first listed (listNoteAnchors' order; parseBlocks: the first listed for a
  // start wins). When that one is another note's row's (a paragraph standing alone as a note took it), the save made the block an anchor of its own: of the anchors
  // at that start that are a row's of this note, the newest (review of PR #1941, round 1, point 5: the row the save just wrote is the one shown, as on main).
  // `anchorsOnText`: where they stand on `markdown` when it is a merged view, not the text the rows were measured on (services/shownBody.ts shownBlocksOf)
  const valid = anchorsOnText ? anchorsOnText.map((a) => ({ id: a.id, from: a.from }))
    : (await listNoteAnchors(workspaceId, noteId)).filter((a) => a.status === "valid").map((a) => ({ id: a.anchorId, from: a.span.from }));
  const lent = valid.length === 0 ? new Set<string>() : new Set((await db.selectFrom("block_nodes").select("anchor_id")
    .where("workspace_id", "=", workspaceId).where("note_id", "<>", noteId).where("anchor_id", "in", valid.map((a) => a.id)).execute()).map((r) => r.anchor_id));
  const all = parseBlocks(markdown, valid);
  const own = parseBlocks(markdown, valid.filter((a) => refs.has(a.id)).reverse());
  for (const [i, b] of all.entries()) if (b.ref && lent.has(b.ref)) b.ref = own[i]?.ref ?? null;
  const byRef = new Map(rows.map((r) => [r.block_ref, r]));
  const idOfIndex = new Map<number, string>();
  const shown = new Set<string>();
  // Document order: a parent's row is known before its children's.
  for (const [index, b] of all.entries()) {
    const row = b.ref ? byRef.get(b.ref) : undefined;
    if (!row || shown.has(row.id)) continue;
    idOfIndex.set(index, row.id);
    shown.add(row.id);
    const parentId = parentRowId(all, b, idOfIndex);
    const text = cutToUnits(markdown.slice(b.start, b.end), TEXT_CACHE_MAX);
    const same = row.parent_block_id === parentId && row.kind === b.kind && row.label === b.label && row.text_cache === text && !row.hidden;
    if (same && !touched?.has(row.id)) continue;
    await q(
      `UPDATE block_nodes SET parent_block_id = $2, kind = $3, label = $4, text_cache = $5, hidden_at = NULL, updated_at = now()
        WHERE id = $1`, [row.id, parentId, b.kind, b.label, text],
    );
  }
  // A paragraph standing alone as a note (detached_note_id) has no text here by design: it stays as it is.
  const gone = rows.filter((row) => !shown.has(row.id) && row.detached_note_id === null);
  if (gone.length === 0) return;
  // A row that is not shown says what its anchor's quote says (the last text the paragraph had, which travels with the anchor), never what this node
  // happened to derive last: a node that did not take every write holds an older text, and the save that brings the line back reads it as the line before.
  const quotes = new Map((await listNoteAnchors(workspaceId, noteId)).map((a) => [a.anchorId, a.quote.text]));
  for (const row of gone) {
    const said = quotedColumns(quotes.get(row.block_ref), row.text_cache);
    const kind = said?.kind ?? row.kind, label = said?.label ?? row.label, text = said?.text ?? row.text_cache;
    if (row.hidden && label === row.label && text === row.text_cache && kind === row.kind) continue;
    await q(`UPDATE block_nodes SET kind = $2, label = $3, text_cache = $4, hidden_at = COALESCE(hidden_at, now()), updated_at = now() WHERE id = $1`,
      [row.id, kind, label, text]);
  }
}

/** A row's display columns as an anchor's quote (the paragraph's own lines) gives them: the words are the quote's whenever there is one, never this node's.
 *  `held` is the row's text so far (withMarkOf). Null when there is no quote (an anchors unit too large to carry it); `kind` and `label` are left out when
 *  the quote reads as no block at all. */
function quotedColumns(quote: string | undefined, held: string): { kind?: ParsedBlock["kind"]; label?: string; text: string } | null {
  const own = quote?.replace(/^[ \t]+/, "") ?? ""; // a nested line's indent alone would read as a code block
  if (!own) return null;
  const source = withMarkOf(own, held);
  const block = parseBlocks(source, [])[0];
  return { kind: block?.kind, label: block?.label, text: cutToUnits(block ? source.slice(block.start, block.end) : source, TEXT_CACHE_MAX) };
}

/** A quote whose `{…}` was taken out gets back the one `held` says: its words are what the paragraph's tags answered to (carriedTags; matchReceivedTags on
 *  a node that first gets the row hidden has nothing else to tell them by), and its task line is read by it (taskLineIn). */
function withMarkOf(own: string, held: string): string {
  if (parseBlocks(own, [])[0]?.start === 0) return own;
  const had = parseBlocks(held, [])[0];
  const mark = had?.marks.run;
  if (!had || !mark) return own;
  // where the grammar reads it: the end of a paragraph's last line, of any other block's first
  const nl = had.kind === "paragraph" ? -1 : own.indexOf("\n");
  const at = nl === -1 ? own.length : nl;
  return `${own.slice(0, at).trimEnd()} ${held.slice(mark.from, mark.to)}${own.slice(at)}`;
}

/** How many new rows one INSERT of a save writes at most (10 parameters a row, under the 65,535 one statement takes). */
const INSERT_PART_ROWS = 5000;

/** The id a new paragraph row of anchor `anchorId` gets: derived from the anchor's (derivedIdName.blockNode), so two nodes that each make the row for one anchor make the same
 *  row; a random one when a row already has that id (a row whose anchor was renamed keeps the id it was made with), so making the row never fails on the derivation. */
async function blockRowIdFor(workspaceId: string, anchorId: string): Promise<string> {
  const id = derivedId(derivedIdName.blockNode(workspaceId, anchorId));
  return (await db.selectFrom("block_nodes").select("id").where("id", "=", id).executeTakeFirst()) ? randomUUID() : id;
}

/** The first character of the line a span starts on, past its indentation: where the parser says its block starts. */
function startOf(markdown: string, from: number): number {
  let at = from;
  while (at < markdown.length && (markdown[at] === " " || markdown[at] === "\t")) at++;
  return at;
}

/** A task line's title: its text after the box, up to its `{…}` — whole,
 *  where the block's label stops at 60 characters. */
function taskLineTitle(markdown: string, block: ParsedBlock): string {
  const from = block.checkbox!.at + 2;
  const nl = markdown.indexOf("\n", from);
  const lineEnd = nl === -1 ? markdown.length : nl;
  const run = block.marks.run;
  const to = run && run.from >= from && run.from <= lineEnd ? run.from : lineEnd;
  const line = markdown.slice(from, to);
  const id = trailingBlockId(line);
  return (id ? line.slice(0, id.start) : line).trim() || block.label;
}

/** The task line a row's text (`text_cache`: the block as the stored body had it before this save) holds: its title and box, or null when it
 *  holds none (it was no checkbox line, or its text was cut). */
function taskLineIn(text: string): { title: string; checked: boolean } | null {
  const first = parseBlocks(text, [])[0];
  return first?.start === 0 && first.checkbox ? { title: taskLineTitle(text, first), checked: first.checkbox.checked } : null;
}

/** The row id of `block`'s parent: the nearest enclosing block node with an
 *  id (an id-less one in between is no node yet, so it is skipped). */
function parentRowId(all: ParsedBlock[], block: ParsedBlock, idOfIndex: Map<number, string>): string | null {
  let p = block.parent;
  while (p !== null) {
    const id = idOfIndex.get(p);
    if (id) return id;
    p = all[p]!.parent;
  }
  return null;
}

async function setTags(workspaceId: string, blockId: string, tagIds: string[]): Promise<void> {
  // Only the difference is written, so a tag that stays keeps its write stamp (db/migrations/194_stamps_s2.sql).
  await q(`DELETE FROM block_node_tags WHERE block_node_id = $1 AND tag_id <> ALL($2::uuid[])`, [blockId, tagIds]);
  if (tagIds.length) {
    await q(
      `INSERT INTO block_node_tags (block_node_id, tag_id, workspace_id) SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`,
      [blockId, tagIds, workspaceId],
    );
  }
}

/** Marks a tag a block save created (value: the note), so the tag can go
 *  again if the block drops it before anything else uses it — a name caught
 *  mid-typing (`{重}` before `{重要}`) must not stay behind as a tag. */
const AUTO_TAG_KEY = "_block_autotag";


/** What the paragraphs keep from the last save. A name a paragraph's `{…}` already said means a tag the paragraph carries, not whatever holds that
 *  name now: a rename (here or on another node) leaves the text as it was. So such names (`names`) are not looked up, and `tags` are the row's own,
 *  less those of names taken out since. Only names written since are resolved (tagHierarchy.tagIdForWrittenName).
 *  Only where the row's words and tags are still the ones last matched (`tags_matched`). A change received from another node can leave the text of one
 *  write beside the tags of another: then, and for a row never matched, all its names are resolved. So are they when a tag of the row is in the trash,
 *  or when which tag a taken-out name meant cannot be told (two names meant one tag, or the name now names none of them). */
async function carriedTags(
  workspaceId: string,
  blocks: ReadonlyArray<{ ref: string; row: Pick<Row, "tags_matched" | "tag_ids" | "text_cache">; words: string[] }>,
  isTagWord: (name: string) => boolean,
): Promise<Map<string, { names: Set<string>; tags: string[] }>> {
  const out = new Map<string, { names: Set<string>; tags: string[] }>();
  const carrying = blocks.filter(({ row }) => row.tags_matched !== null && sameSet(row.tags_matched.tags, row.tag_ids)
    && sameSet(row.tags_matched.words, namesOf((parseBlocks(row.text_cache, [])[0]?.tags ?? []).filter(isTagWord))));
  if (carrying.length === 0) return out;
  const live = new Set((await db.selectFrom("content_nodes").select("id").where("workspace_id", "=", workspaceId)
    .where("id", "in", [...new Set(carrying.flatMap((x) => x.row.tag_ids))]).where("deleted_at", "is", null).execute()).map((r) => r.id));
  for (const { ref, row, words } of carrying) {
    if (!row.tag_ids.every((id) => live.has(id))) continue;
    const wrote = row.tags_matched!.words;
    const now = new Set(namesOf(words));
    const names = new Set(wrote.filter((n) => now.has(n)));
    const taken = wrote.filter((n) => !now.has(n));
    if (names.size === 0 || (taken.length > 0 && wrote.length !== row.tag_ids.length)) continue;
    let tags: string[] | null = row.tag_ids;
    for (const name of taken) {
      const { id } = await tagIdForWrittenName(workspaceId, name, { create: false });
      if (!id || !tags.includes(id)) { tags = null; break; }
      tags = tags.filter((t) => t !== id);
    }
    if (tags?.length) out.set(ref, { names, tags });
  }
  return out;
}

/** The words of `{…}` that are the tasks' and review modules' own, not tag names. */
async function reservedWords(workspaceId: string) {
  const tasks = taskSeam(), review = reviewSeam();
  const taskWords = new Set(tasks ? await tasks.lineWords(workspaceId) : [TASK_TAG_NAME]);
  const reviewWords = new Set(review ? await review.cardWords(workspaceId) : []);
  return {
    taskWords,
    isTaskWord: (name: string): boolean => taskWords.has(writtenTagName(name).toLowerCase()),
    isReviewWord: (name: string): boolean => reviewWords.has(writtenTagName(name).toLowerCase()),
  };
}

/** For paragraphs that arrived from another node (by change bundle: `ids`; by a snapshot join: all of them): take their words and tags as they
 *  arrived as matched, so that a save here keeps a tag renamed before. Not where a name they say now names a live tag they do not carry: the words
 *  of one write may have arrived beside the tags of another, and the next save looks the names up. A row already matched keeps its own. In the
 *  caller's transaction. */
export async function matchReceivedTags(workspaceId: string, ids?: readonly string[]): Promise<void> {
  if (ids && ids.length === 0) return;
  const idOf = writtenTagIds(workspaceId);
  const matches: { id: string; match: TagMatch }[] = [];
  for (const { id, match } of await unmatchedParagraphs(workspaceId, ids && { ids })) {
    const meant: (string | null)[] = [];
    for (const word of match.words) meant.push(await idOf(word));
    if (meant.every((tag) => tag === null || match.tags.includes(tag))) matches.push({ id, match });
  }
  await writeTagMatches(matches);
}

/** The one rule for a change that can make a written name stop meaning its tag (a rename, a move, a merge, a change bundle): the paragraphs not matched
 *  yet that carry one of `tagIds` or a tag under it, and whose names mean exactly the tags they carry, are matched if the change ends that, so that
 *  their next save keeps those tags. Call before the change (what the names mean is read now); call the returned function after it. Names that still
 *  mean the same tags write nothing. Both in the caller's transaction. */
export async function planTagMatches(workspaceId: string, tagIds: readonly string[]): Promise<() => Promise<void>> {
  const carrying = new Set<string>();
  for (const root of tagIds) for (const id of [root, ...(await descendantsOf(workspaceId, root))]) carrying.add(id);
  if (carrying.size === 0) return async () => {};
  const matches = await meaningTheirTags(workspaceId, await unmatchedParagraphs(workspaceId, { carrying: [...carrying] }));
  return async () => {
    const still = new Set(await meaningTheirTags(workspaceId, matches));
    await writeTagMatches(matches.filter((m) => !still.has(m)));
  };
}

/** Those of `rows` whose names mean, now, exactly the tags they carry. */
async function meaningTheirTags(workspaceId: string, rows: ReadonlyArray<{ id: string; match: TagMatch }>): Promise<{ id: string; match: TagMatch }[]> {
  const idOf = writtenTagIds(workspaceId);
  const out: { id: string; match: TagMatch }[] = [];
  for (const row of rows) {
    const meant = new Set<string | null>();
    for (const word of row.match.words) meant.add(await idOf(word));
    if (meant.size === row.match.tags.length && row.match.tags.every((tag) => meant.has(tag))) out.push(row);
  }
  return out;
}

/** The paragraph rows with tags and no match, each with what a match of it would be: the names its `{…}` says and the tags it carries. */
async function unmatchedParagraphs(workspaceId: string, only?: { ids: readonly string[] } | { carrying: readonly string[] }) {
  let query = db.selectFrom("block_nodes as b").innerJoin("block_node_tags as t", "t.block_node_id", "b.id")
    .select(["b.id", "b.text_cache", sql<string[]>`array_agg(t.tag_id::text)`.as("tags")])
    .where("b.workspace_id", "=", workspaceId).where("b.tags_matched", "is", null).groupBy("b.id");
  if (only && "ids" in only) query = query.where("b.id", "in", [...only.ids]);
  if (only && "carrying" in only) {
    query = query.where("b.id", "in", db.selectFrom("block_node_tags").select("block_node_id").where("tag_id", "in", [...only.carrying]));
  }
  const rows = await query.execute();
  if (rows.length === 0) return [];
  const { isTaskWord, isReviewWord } = await reservedWords(workspaceId);
  return rows.map((r) => {
    const words = namesOf((parseBlocks(r.text_cache, [])[0]?.tags ?? []).filter((t) => !isTaskWord(t) && !isReviewWord(t)));
    return { id: r.id, match: { words, tags: r.tags } };
  });
}

/** The live tag each written name means now (null: none), each name looked up once. */
function writtenTagIds(workspaceId: string): (name: string) => Promise<string | null> {
  const seen = new Map<string, string | null>();
  return async (name) => {
    if (!seen.has(name)) seen.set(name, (await tagIdForWrittenName(workspaceId, name, { create: false })).id);
    return seen.get(name)!;
  };
}

/** One statement for all rows (each statement that writes paragraph rows runs their statement-level triggers once). Writes no unit, moves no `updated_at`. */
async function writeTagMatches(rows: readonly { id: string; match: TagMatch | null }[]): Promise<void> {
  if (rows.length === 0) return;
  await sql`UPDATE block_nodes b SET tags_matched = x.match
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(id uuid, match jsonb) WHERE b.id = x.id`.execute(db);
}

/** Tag names (as written in `{…}` or as `#tags`) → class_tag ids, keyed by the
 *  name exactly as given. Each resolves by the one written-name rule
 *  (tagHierarchy.tagIdForWrittenName: from the root, exact title first, else
 *  the one case-insensitive match), as frontmatter tags and quick capture do;
 *  a name that names no tag creates it, as an inline `#新標籤` does, marked as
 *  the block save's. A name with no segment (`{/}`) maps to nothing. */
async function resolveTagNames(workspaceId: string, noteId: string, names: string[], actor: ActorCtx): Promise<Map<string, string>> {
  const idOf = new Map<string, string>();
  for (const name of new Set(names.map(writtenTagName))) {
    // A system job (rewriting a note's text, not tagging it) holds no authority to make a tag: a name that names none stays unresolved.
    const { id, created } = await tagIdForWrittenName(workspaceId, name, { create: !systemJobOf(actor), actor });
    if (!id) continue;
    await markAutoTags(workspaceId, created.map((tagId) => ({ tagId, noteId })));
    idOf.set(name, id);
  }
  // `{a, #a}` land on one tag; `{A}` too, unless a tag titled exactly `A` exists.
  const out = new Map<string, string>();
  for (const n of names) {
    const id = idOf.get(writtenTagName(n));
    if (id) out.set(n, id);
  }
  return out;
}

/** Mark tags as made by a block save of `noteId` (AUTO_TAG_KEY, source `derived`: no unit, so it never travels). Written where the block save made the tag, and,
 *  on a node that took that save by change bundle, for the tags autoTagsMadeBy finds (services/receivedDerivation.ts): both nodes then drop the same stray tags. */
async function markAutoTags(workspaceId: string, marks: readonly { tagId: string; noteId: string }[]): Promise<void> {
  for (const { tagId, noteId } of marks) {
    await q(
      `INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source)
       VALUES ($1, $2, $3, $4, 'text', 'derived') ON CONFLICT (node_id, key) DO NOTHING`,
      [workspaceId, tagId, AUTO_TAG_KEY, noteId],
    );
  }
}

/** For a node that took tags by change bundle: mark those a block save made (markAutoTags), given as the paragraph rows each was made with
 *  (spine/receivedDerivation.ts tagsMadeWithTheirMark: one write made the tag and the mark). The note is the paragraph's. A tag already marked keeps its mark. */
export async function markReceivedAutoTags(workspaceId: string, made: readonly { tagId: string; blockNodeId: string }[]): Promise<void> {
  if (made.length === 0) return;
  const noteOf = new Map((await db.selectFrom("block_nodes").select(["id", "note_id"])
    .where("workspace_id", "=", workspaceId).where("id", "in", made.map((m) => m.blockNodeId)).execute()).map((r) => [r.id, r.note_id] as const));
  await markAutoTags(workspaceId, made.flatMap((m) => (noteOf.has(m.blockNodeId) ? [{ tagId: m.tagId, noteId: noteOf.get(m.blockNodeId)! }] : [])));
}

/** The notes the paragraph rows `ids` are in (for a node that took the rows by bundle: services/receivedDerivation.ts). */
export async function notesOfBlockRows(workspaceId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  return [...new Set((await db.selectFrom("block_nodes").select("note_id").where("workspace_id", "=", workspaceId).where("id", "in", [...ids]).execute()).map((r) => r.note_id))];
}

/** Paragraph rows as a received change names them (services/receivedEvents.ts): the rows `of.ids`, and every row of the notes `of.notes`, each with its
 *  note, its own tags (sorted), its standing-alone child, its anchor and whether it is hidden. Rows not here are absent. */
export async function paragraphRowsOf(workspaceId: string, of: { ids: readonly string[]; notes: readonly string[] }): Promise<Map<string, ParagraphRowState>> {
  const ids = of.ids.filter(isUuid), notes = of.notes.filter(isUuid);
  if (ids.length === 0 && notes.length === 0) return new Map();
  const rows = await db.selectFrom("block_nodes").select(["id", "note_id", "detached_note_id", "anchor_id", "hidden_at"]).where("workspace_id", "=", workspaceId)
    .where((eb) => eb.or([...(ids.length ? [eb("id", "in", ids)] : []), ...(notes.length ? [eb("note_id", "in", notes)] : [])])).execute();
  const tagsOf = new Map<string, string[]>();
  if (rows.length) {
    for (const t of await db.selectFrom("block_node_tags").select(["block_node_id", "tag_id"]).where("block_node_id", "in", rows.map((r) => r.id)).execute()) {
      tagsOf.set(t.block_node_id, [...(tagsOf.get(t.block_node_id) ?? []), t.tag_id]);
    }
  }
  return new Map(rows.map((r) => [r.id, { note: r.note_id, detached: r.detached_note_id, anchor: r.anchor_id, hidden: r.hidden_at !== null,
    tags: (tagsOf.get(r.id) ?? []).sort() }] as const));
}
export type ParagraphRowState = { note: string; tags: string[]; detached: string | null; anchor: string | null; hidden: boolean };

/** Tags this save's blocks dropped that a block save created and nothing
 *  uses now (no note, no block, no child tag, no schema or page text): moved
 *  to the trash, as a stray caught mid-typing. Anything else keeps them. */
async function dropUnusedAutoTags(workspaceId: string, dropped: Set<string>, actor: ActorCtx): Promise<void> {
  if (dropped.size === 0) return;
  // Lock the tags before asking whether anything uses them: a write giving
  // one a member (node_tags / block_node_tags) holds a key-share lock on it
  // through the foreign key, which FOR UPDATE waits for — so a member added
  // concurrently is either seen below or added after this decision commits.
  await q(
    `SELECT id FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[]) AND ${liveNodeSql()} ORDER BY id FOR UPDATE`,
    [workspaceId, [...dropped]],
  );
  const unused = (await q<{ id: string }>(
    `SELECT t.id::text FROM content_nodes t
       JOIN node_attributes a ON a.node_id = t.id AND a.key = $3
      WHERE t.workspace_id = $1 AND t.id = ANY($2::uuid[]) AND ${liveNodeSql("t")}
        AND t.tag_schema IS NULL AND t.reserved_key IS NULL AND coalesce(t.markdown, '') = ''
        AND NOT EXISTS (SELECT 1 FROM node_tags nt WHERE nt.tag_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM block_node_tags bt WHERE bt.tag_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM content_nodes c WHERE c.parent_id = t.id AND ${liveNodeSql("c")})`,
    [workspaceId, [...dropped], AUTO_TAG_KEY],
  )).rows;
  for (const { id } of unused) {
    // Its own savepoint: a tag this actor may not trash just stays.
    try {
      await withSavepoint(() => trashNode(actor, workspaceId, id, { uiContext: "block.tag.unused" }));
    } catch (error) {
      if (!(error instanceof AuthorityError)) throw error;
    }
  }
}

// ── Queries (B1c) ───────────────────────────────────────────────────────────
// A block node has only the tags written in its own `{…}`: none come down from the block above or the note, as a
// note takes none from its parent (owner 2026-11-09, docs/architecture/block-nodes.md §5).

/** Whether any of these block nodes carries a tag (a removed or restored paragraph keeps its tags; the sync delta asks
 *  whether the tag catalog's block_usage_count could have moved). */
export async function anyBlockHasTags(blockIds: readonly string[]): Promise<boolean> {
  return !!(await db.selectFrom("block_node_tags").select("block_node_id").where("block_node_id", "in", [...blockIds]).limit(1).executeTakeFirst());
}

/** Whether any of these notes carries a paragraph with a tag (the sync delta asks, after a note is deleted, restored, hidden or
 *  moved, whether the tag catalog's block_usage_count could have moved). */
export async function anyNoteHasTaggedBlocks(noteIds: readonly string[]): Promise<boolean> {
  return !!(await db.selectFrom("block_nodes as b").innerJoin("block_node_tags as bt", "bt.block_node_id", "b.id")
    .select("b.id").where("b.note_id", "in", [...noteIds]).limit(1).executeTakeFirst());
}

/** The notes holding a paragraph tagged with one of `tagIds` itself, for a write that keeps their text true
 *  (services/tagNameFollow.ts). */
export async function noteIdsTaggingBlocks(workspaceId: string, tagIds: readonly string[]): Promise<string[]> {
  return (await db.selectFrom("block_nodes as b").innerJoin("block_node_tags as bt", "bt.block_node_id", "b.id")
    .select("b.note_id").distinct().where("bt.workspace_id", "=", workspaceId).where("bt.tag_id", "in", [...tagIds])
    .orderBy("b.note_id").execute()).map((r) => r.note_id);
}

/** The names in the `{…}` of note `noteId`'s text `markdown` and the tag each means, by where the braces start. A name the paragraph already said when last
 *  saved means a tag the paragraph carries, whatever holds that name now (carriedTags): `stale` marks a name that no longer names it. Any other name means
 *  what it names now. Read it while the tags still have their names, for a write that keeps the text true (services/tagNameFollow.ts). */
export async function writtenTagMeanings(workspaceId: string, noteId: string, markdown: string): Promise<Map<number, WrittenMeaning[]>> {
  const anchors = (await listNoteAnchors(workspaceId, noteId)).filter((a) => a.status === "valid");
  const blocks = parseBlocks(markdown, anchors.map((a) => ({ id: a.anchorId, from: a.span.from }))).filter((b) => b.marks.tagSlot);
  if (!blocks.length) return new Map();
  const rows = await db.selectFrom("block_nodes as b").leftJoin("block_node_tags as t", "t.block_node_id", "b.id")
    .select(["b.block_ref", "b.text_cache", sql<TagMatch | null>`b.tags_matched`.as("tags_matched"),
      sql<string[]>`coalesce(array_agg(t.tag_id::text) FILTER (WHERE t.tag_id IS NOT NULL), '{}')`.as("tag_ids")])
    .where("b.workspace_id", "=", workspaceId).where("b.note_id", "=", noteId).groupBy("b.id").execute();
  const byRef = new Map(rows.map((r) => [r.block_ref, r]));
  const { isTaskWord, isReviewWord } = await reservedWords(workspaceId);
  const isTagWord = (name: string): boolean => !isTaskWord(name) && !isReviewWord(name);
  const carried = await carriedTags(workspaceId, blocks.flatMap((b) => {
    const row = b.ref ? byRef.get(b.ref) : undefined;
    return row ? [{ ref: b.ref!, row, words: b.tags.filter(isTagWord) }] : [];
  }), isTagWord);
  const idOf = writtenTagIds(workspaceId);
  const out = new Map<number, WrittenMeaning[]>();
  for (const b of blocks) {
    const kept = b.ref ? carried.get(b.ref) : undefined;
    const meanings: WrittenMeaning[] = [];
    const unpaired: string[] = [];
    const free = new Set(kept?.tags ?? []);
    for (const name of namesOf(b.tags.filter(isTagWord))) {
      const now = await idOf(name);
      if (!kept?.names.has(name)) { if (now) meanings.push({ name, tagId: now, stale: false }); }
      else if (now && free.delete(now)) meanings.push({ name, tagId: now, stale: false });
      else unpaired.push(name);
    }
    // Which old name stood for which of the tags left over is not stored. The `{…}` is a set, so as many names as tags may be paired in any order.
    const left = [...free];
    if (left.length === 1 || left.length === unpaired.length) {
      unpaired.forEach((name, i) => meanings.push({ name, tagId: left[left.length === 1 ? 0 : i]!, stale: true }));
    }
    // by where the `{…}` itself starts, the place renameBlockTags edits: a `{{function}}` before it is not part of it
    out.set(b.marks.tagSlot!.from, meanings);
  }
  return out;
}
type WrittenMeaning = { name: string; tagId: string; stale: boolean };

/** A block node a tag's page lists: its words, and the note it is in. */
export type TagBlockRow = { id: string; note_id: string; note_title: string; label: string };

/** One page of the block nodes carrying `tagId` or one of its member tags themselves (tagHierarchy.memberTagIds,
 *  the rule the page lists its notes by), in notes the reader can read: by note title, then where in the note.
 *  `direct`: only `tagId` itself (what the delete confirmation names). The catalog's block_usage_count is the same
 *  direct count for every tag, from the same blockQuerySql. */
export async function tagBlocks(actor: ActorCtx, workspaceId: string, tagId: string, page: PageInput, { direct = false }: { direct?: boolean } = {}): Promise<Page<TagBlockRow>> {
  const params: unknown[] = [workspaceId];
  const blocks = blockQuerySql(params, { tagIds: direct ? [tagId] : await memberTagIds(workspaceId, tagId), actor, within: null });
  const rows = (await q<TagBlockRow & { total: string }>(
    `WITH hits AS (${blocks})
     SELECT h.block_id::text AS id, h.note_id::text, n.title AS note_title, h.label, count(*) OVER () AS total
       FROM hits h JOIN content_nodes n ON n.id = h.note_id
      ORDER BY n.title, n.id, h.block_at, h.block_id
      ${pageSql(page, params)}`,
    params,
  )).rows;
  const { rows: listed, next } = pageOf(rows.map(({ total: _total, ...row }) => row), page);
  return { rows: listed, total: Number(rows[0]?.total ?? 0), next };
}

/** The SQL of the block nodes a tag query lists (§9), for a query to put beside its notes (services/nodeQuery.ts):
 *  blocks whose own tags hold one of `tagIds`. Only blocks of notes the reader can read, live, not hidden and not
 *  system machinery (the reader's scope over the alias `n`). It yields (note_id, block_id, block_ref, label,
 *  block_at). Its parameters are pushed onto `params`, whose $1 must be the workspace id. */
export function blockQuerySql(params: unknown[], opts: {
  /** Blocks carrying one of these tags; absent: every block that carries any tag (the catalog's usage count). */
  tagIds?: string[];
  /** Whose reading rights apply. */
  actor: ActorCtx | null;
  /** List only blocks of these notes (a published subset); null: every note the reader reads. */
  within: readonly string[] | null;
}): string {
  const tags = opts.tagIds ? params.push(opts.tagIds) : null;
  const scope = `n.hidden = false AND ${liveNodeSql("n")} AND ${LISTED_NODE_SQL("n")} AND ${readableScopeSql(opts.actor, "n", params)}`
    + (opts.within ? ` AND n.id = ANY($${params.push(opts.within)}::uuid[])` : "");
  return `SELECT b.note_id, b.id AS block_id, b.block_ref, b.label, b.created_at AS block_at
       FROM block_nodes b JOIN content_nodes n ON n.id = b.note_id
      WHERE b.workspace_id = $1 AND b.hidden_at IS NULL AND ${presentNoteIdSql("b.detached_note_id")} IS NULL AND ${scope}
        AND EXISTS (SELECT 1 FROM block_node_tags bt WHERE bt.block_node_id = b.id${tags === null ? "" : ` AND bt.tag_id = ANY($${tags}::uuid[])`})`;
}

/** A recurring task written as a line of a note: the line stands for the occurrence that is current. Lines that point at
 *  `fromTaskId` point at `toTaskId` afterwards: on to a later occurrence, or back to an earlier one. A task has one line at
 *  most: when `toTaskId` already has one, nothing moves. Returns whether a line moved. Runs in the caller's transaction;
 *  each occurrence keeps its own history. When to move is modules/tasks/currentLine.ts's to say. */
export async function moveTaskLine(workspaceId: string, fromTaskId: string, toTaskId: string): Promise<boolean> {
  const taken = await db.selectFrom("block_nodes").select("id").where("workspace_id", "=", workspaceId).where("task_id", "=", toTaskId).executeTakeFirst();
  if (taken) return false;
  const moved = await db.updateTable("block_nodes").set({ task_id: toTaskId })
    .where("workspace_id", "=", workspaceId).where("task_id", "=", fromTaskId).returning("id").execute();
  return moved.length > 0;
}

/** For a move no step of a person's asked for (modules/tasks/currentLine.ts settleLines): recorded as an update of both
 *  tasks, which is what tells the other screens to read them again (services/sync/delta.ts). */
export async function recordTaskLineMoved(workspaceId: string, fromTaskId: string, toTaskId: string, actor: ActorCtx): Promise<void> {
  for (const id of [fromTaskId, toTaskId]) {
    await event(workspaceId, "TASK_UPDATED", "node", id, { line_moved_to: toTaskId }, eventActorType(actor.type), actor.id);
  }
}
