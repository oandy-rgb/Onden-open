// What a node derives from the rows another node's change bundle wrote here (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.12, batch 4a): the
// finishing step of spine/stampedImport.ts applyChangeBundle, in its transaction, once every row of the bundle is in (spine/receivedDerivation.ts is the slot).
//
// THE RULE: reproduce what the node that wrote derived, with the SAME functions its write path uses, and nothing it replicated. What the writer's node wrote as a
// unit (anchors, paragraph rows and their tags, a line's task, review marks, tags a block save made or dropped, the attributes its text gives: migration 223) came
// in the bundle and is never written again here — a second task for one `- [ ] milk {task}` line, a second anchor, stamps of this node on the writer's write.
// What is derived (no stamp watches it) is worked out again from the merged state:
//   a note's body unit changed or it was made
//                         → shownBody.ts refreshShownBodies: what the note shows while its body holds more than one head (the heads merged as a view, never a
//                           write); everything below that reads a note's text reads that shown text;
//   a note's body, anchors or paragraph rows changed, it was made, or it came back from the trash
//                         → bodyDerivation.ts deriveFromBody: its `[[links]]` out and link index, its paragraph rows' display, its anchor id index;
//   its space changed (written, or following its tree)
//                         → spaces.ts relinkAfterMove: edges that now cross spaces go, its links out and in are resolved in its new space;
//   it was made, came back, or its title or slug changed (and an `aliases` value changed: nodeCommits.ts)
//                         → wikilinkEdges.ts relinkTarget: the links INTO it;
//   a tag a block save made → blockNodes.ts markReceivedAutoTags (`_block_autotag`, derived: both nodes then drop the same stray tags);
//   a tag applied or removed, a tag's schema, parent or trash changed (a tag made again under its id changes its schema: the tags that name it as parent
//                         inherit from it again, read from their parent column; migration 265)
//                         → attributeChange.ts retypeGoverned, the rows whose type is no unit only;
//   it was deleted for good (a `*` tombstone took the row)
//                         → nodeTrash.ts forgetPurgedNotes: its events, queued work, blobs, uploads and stored snapshot copy, read before the row went;
//   the modules' hooks    → spine/nodeHooks.ts with `received`: only modules that declare nodeHooksOnReceive (the website requests a rebuild when a note is
//                           unpublished, hidden, trashed, deleted or changes space — a leak if missed; the semantic index embeds a body);
//   a person or AI operator was removed
//                         → outbox.ts withdrawHeldEffectsOf: what they asked for that waits here for the owner is withdrawn, as the removal does where it is made;
//   a space, its switches or members changed, a note's space changed or a note was deleted for good
//                         → the membership epoch (db.ts bumpMembershipEpoch), so mirror clients reconcile.
// This node's own: the backup intent and the content hooks of a changed body (outbox rows, node-local), and the events of the received changes in its own log
// (services/receivedEvents.ts: the kinds a local write records, marked as received by spine/receivedEvents.ts; batch 4b).
// The derivation writes no unit: test/receivedDerivation.integration.test.ts compares every unit and stamp of the workspace before and after it.
import type { BundleItem } from "../spine/snapshotSql.js";
import { deriving as step, setReceivedDerivation, tagsMadeWithTheirMark, type ReceivedBundle } from "../spine/receivedDerivation.js";
import { nodeLifecycleCommitted, nodeVisibilityCommitted, spaceAudienceCommitted } from "../spine/nodeHooks.js";
import { bumpMembershipEpoch } from "../db.js";
import { db } from "../dbKysely.js";
import { isUuid } from "@onden/markdown";
import { isTag } from "@onden/markdown/contract";
import type { ActorCtx, ActorType } from "../types.js";
import { deriveFromBody } from "./bodyDerivation.js";
import { notesWithIds, relinkTarget } from "./wikilinkEdges.js";
import { relinkAfterMove } from "./spaces.js";
import { markReceivedAutoTags, matchReceivedTags, planTagMatches, notesOfBlockRows, paragraphRowsOf } from "./blockNodes.js";
import { retypeGoverned } from "./attributeChange.js";
import { contentOfNotesToPurge, forgetPurgedNotes, type PurgedContent } from "./nodeTrash.js";
import { enqueueBackup, withdrawHeldEffectsOf } from "./outbox.js";
import { runCascade } from "../spine/mutate.js";
import { putBlob } from "./blobs.js";
import { sha256Hex } from "../utils.js";
import { nodeAttributeCommitted, nodeContentCommitted } from "./nodeCommits.js";
import { readBefore, receivedEventsOf, type EventsBefore, type MergedReads } from "./receivedEvents.js";
import { encodeSnapshot, type AttributeSnapshot } from "./eventLog/index.js";
import { notesHistoryMayChange, storedViewsRule } from "./noteMerge/index.js";
import { refreshShownBodies, shownBlocksOf, shownBodiesOf, shownBodyKinds } from "./shownBody.js";
import { appendReceivedEvents } from "../spine/receivedEvents.js";
import { refreshTwinPairs } from "./tasksStore.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { log } from "../logger.js";
import { sql } from "kysely";

/** What the derivation reads of a note, before the merge and after it. */
type NoteState = { live: boolean; space: string | null; hidden: boolean; title: string; slug: string; tag: boolean; markdown: string; parent: string | null; orderKey: string; orderStamp: string };
/** `keys`: every note the bundle carries (held here or not); `notes`: those held here, as they were. */
type Prepared = { workspaceId: string; keys: string[]; notes: Map<string, NoteState>; purging: { ids: string[]; content: PurgedContent } | null; events: EventsBefore; newBlocks: string[];
  /** blockNodes.ts planTagMatches, for the tags held here whose name, parent or deletion the bundle writes. */
  keepParagraphs: () => Promise<void> };

const NOTES = "content_nodes";
const RECEIVED = { received: true } as const;

/** The row key an item of the bundle names (the row's own label's stamp, or the tombstone's). */
const rowKeyOf = (item: BundleItem): string | undefined =>
  item.kind === "row" ? item.stamps.find((s) => s.label === item.table)?.rowKey : item.stamp.rowKey;

async function notesAsTheyAre(workspaceId: string, ids: readonly string[]): Promise<Map<string, NoteState>> {
  if (ids.length === 0) return new Map();
  // by the primary key, one look-up a note (wikilinkEdges.ts notesWithIdsSql): `workspace_id = … AND id IN (…)` was a read of every note of the workspace on a
  // real Postgres, twice a bundle (issue #2021)
  const rows = await db.selectFrom(notesWithIds(ids).as("n")).select(["n.id", "n.deleted_at", "n.space_id", "n.hidden", "n.title", "n.slug", "n.node_type", "n.markdown", "n.parent_id", "n.order_key", "n.order_stamp"])
    .where("n.workspace_id", "=", workspaceId).execute();
  return new Map(rows.map((r) => [r.id, { live: r.deleted_at === null, space: r.space_id, hidden: r.hidden, title: r.title, slug: r.slug, tag: isTag(r), markdown: r.markdown ?? "", parent: r.parent_id, orderKey: r.order_key, orderStamp: r.order_stamp }] as const));
}

async function before(workspaceId: string, items: readonly BundleItem[]): Promise<Prepared> {
  const keys = [...new Set(items.filter((i) => i.table === NOTES).map(rowKeyOf).filter((k): k is string => !!k && isUuid(k)))];
  const notes = await notesAsTheyAre(workspaceId, keys);
  // a note held here whose row a tombstone may take: what a permanent delete erases besides the row, read while the row is still here
  const going = items.filter((i) => i.kind === "life" && i.table === NOTES && i.stamp.field === "*" && i.stamp.deleted).map(rowKeyOf).filter((k): k is string => !!k && notes.has(k));
  const purging = going.length ? { ids: going, content: await contentOfNotesToPurge(workspaceId, going) } : null;
  // the paragraph rows the bundle brings that are not here yet: received for the first time (blockNodes.ts matchReceivedTags)
  const blocks = [...new Set(items.filter((i) => i.table === "block_nodes").map(rowKeyOf).filter((k): k is string => !!k && isUuid(k)))];
  const held = await paragraphRowsOf(workspaceId, { ids: blocks, notes: [] });
  const newBlocks = blocks.filter((id) => !held.has(id));
  // a tag the bundle brings may arrive renamed, moved or deleted: which paragraphs here to match is worked out while its names still mean it. A bundle
  // that writes none of those (a colour, a description) costs no look at the paragraphs
  const placed = new Set(items.filter((i) => i.table === NOTES && (i.kind === "life" || i.stamps.some((s) => s.label === NOTES && ["title", "parent", "deleted"].includes(s.field))))
    .map(rowKeyOf));
  const keepParagraphs = await planTagMatches(workspaceId, [...notes].filter(([id, n]) => n.tag && placed.has(id)).map(([id]) => id));
  return { workspaceId, keys, notes, purging, events: await readBefore(workspaceId, items, going), newBlocks, keepParagraphs };
}

/** The workspace owner, as the hooks' actor: the one person a whole-workspace bundle is exchanged for (services/stampedBundle.ts; services/peerExchange.ts reads and takes bundles as them), and a device's snapshot is read as (services/peerAdmission.ts). */
export async function ownerOf(workspaceId: string): Promise<ActorCtx> {
  const row = await db.selectFrom("workspaces as w").innerJoin("actors as a", "a.id", "w.owner_actor_id")
    .select(["a.id", "a.name", "a.type"]).where("w.id", "=", workspaceId).executeTakeFirst();
  // never taken without its hooks: a takedown the website did not hear of is a leak
  if (!row) throw new Error(`workspace ${workspaceId} has no owner: a received change cannot reach its hooks`);
  return { id: row.id, name: row.name, type: row.type as ActorType };
}

/** The merged state the events of the received changes name (services/receivedEvents.ts MergedReads): a value as it stands, a title. */
/** The received values as they stand now, encoded as their events name them (a drawing's value is stored by encodeSnapshot: putBlob / putInkChunks). */
async function receivedSnapshots(workspaceId: string, rows: readonly string[]): Promise<Map<string, AttributeSnapshot>> {
  const pairs = rows.map((row) => ({ row, nodeId: row.slice(0, row.indexOf("/")), key: row.slice(row.indexOf("/") + 1) })).filter((p) => isUuid(p.nodeId));
  const nodes = [...new Set(pairs.map((p) => p.nodeId))];
  if (nodes.length === 0) return new Map();
  const wanted = new Set(pairs.map((p) => p.row));
  const out = new Map<string, AttributeSnapshot>();
  for (const r of await db.selectFrom("node_attributes").select(["node_id", "key", "value", "value_type", "is_inheritable", "source"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", nodes).execute()) {
    const row = `${r.node_id}/${r.key}`;
    if (wanted.has(row)) out.set(row, await encodeSnapshot(r.key, { value: r.value, value_type: r.value_type, is_inheritable: r.is_inheritable, source: r.source }, { workspaceId, nodeId: r.node_id }));
  }
  return out;
}

const mergedReads = (workspaceId: string, snapshots: ReadonlyMap<string, AttributeSnapshot>): MergedReads => ({
  snapshots,
  titles: async (ids) => {
    const good = ids.filter(isUuid);
    if (good.length === 0) return new Map();
    return new Map((await db.selectFrom("content_nodes").select(["id", "title"]).where("workspace_id", "=", workspaceId).where("id", "in", good).execute()).map((r) => [r.id, r.title] as const));
  },
});

const idsOf = (rows: Iterable<string>): string[] => [...new Set(rows)].filter(isUuid).sort();

/**
 * The notes as they were, over the same notes as `now`: `was` and `now` read one set of notes, so "not there before" (made) and "not there after" (gone)
 * mean what they say. `now` reads the bundle's notes and the notes that followed their tree into another space (dbRows.ts RowsReport.followedSpaces);
 * `before` could read only the bundle's notes (which notes follow is decided by the merge). A note that followed and is not one of the bundle's rows wrote no
 * unit: it was here (the merge only moves notes this node holds), and the only thing of it the merge changed is its space, which the report names (`from`).
 * So it was as it is now with that space. Without it here, every such note counted as made: a text stored and a NODE_CREATED written for each note under a
 * folder moved to another space, its lineage begun again. A followed note that is one of the bundle's rows keeps what `before` read.
 */
function withFollowedAsTheyWere(read: ReadonlyMap<string, NoteState>, now: ReadonlyMap<string, NoteState>,
  followed: ReadonlyMap<string, { from: string | null }>): Map<string, NoteState> {
  const was = new Map(read);
  for (const [id, f] of followed) {
    const n = now.get(id);
    if (n && !was.has(id)) was.set(id, { ...n, space: f.from });
  }
  return was;
}


async function after(prepared: Prepared, bundle: ReceivedBundle): Promise<void> {
  const { workspaceId } = prepared;
  const units = bundle.units.map((e) => e.address);
  const of = (table: string, field?: string) => units.filter((u) => u.table === table && (field === undefined || u.field === field)).map((u) => u.row);
  const followed = new Map(bundle.followedSpaces.map((f) => [f.note, f] as const));
  const now = await notesAsTheyAre(workspaceId, idsOf([...prepared.keys, ...followed.keys()]));
  const was = withFollowedAsTheyWere(prepared.notes, now, followed);

  const made = [...now.keys()].filter((id) => !was.has(id));
  const gone = [...was.keys()].filter((id) => !now.has(id));
  const trashed = [...now].filter(([id, n]) => was.has(id) && was.get(id)!.live && !n.live).map(([id]) => id);
  const restored = [...now].filter(([id, n]) => was.has(id) && !was.get(id)!.live && n.live).map(([id]) => id);
  const named = [...now].filter(([id, n]) => was.has(id) && (was.get(id)!.title !== n.title || was.get(id)!.slug !== n.slug)).map(([id]) => id);
  const hiddenChanged = [...now].filter(([id, n]) => was.has(id) && was.get(id)!.hidden !== n.hidden).map(([id]) => id);
  const moved = idsOf([...[...now].filter(([id, n]) => was.has(id) && was.get(id)!.space !== n.space).map(([id]) => id),
    ...[...followed.values()].filter((f) => f.from !== f.to && now.has(f.note)).map((f) => f.note)]);

  // 0. the texts the received changes' events will name, stored now: before the sweep below (a permanent delete erases the blobs no event names, and the
  // events are written last), and before this transaction holds a lock on any blob row (putBlob writes on its own connection: one waiting for a row this
  // transaction deleted waits for ever, review of PR #1997: a statement timeout on real Postgres, stampedSawThreeNodes seed 171997)
  const texts = new Set<string>();
  for (const id of idsOf([...of(NOTES, "body"), ...made])) {
    const n = now.get(id);
    if (n) texts.add(await step("the stored text of a received change", [id], () => putBlob(n.markdown)));
    // and the text it held before: a head written elsewhere from that text is merged from it (shownBody.ts finds a base by its hash), and a node that took
    // the note by snapshot holds it nowhere else
    const w = was.get(id);
    if (w && w.markdown !== n?.markdown) texts.add(await step("the text a received change replaced", [id], () => putBlob(w.markdown)));
  }
  // the same for the values: a drawing's snapshot stores its value (review of PR #1997, confirming round, point 1: a drawing shared with a note deleted for good)
  const snapshots = await step("the stored values of the received changes", [], () => receivedSnapshots(workspaceId, [...new Set(of("node_attributes"))]));
  for (const snap of snapshots.values()) if (typeof snap.value_ref === "string") texts.add(snap.value_ref);

  // 0b. what each note whose body unit changed shows now: its heads merged as a view (shownBody.ts, the one writer of that projection; no unit is written)
  const bodyChanged = new Set([...of(NOTES, "body"), ...of(NOTES, "*")]);
  const shows = idsOf([...bodyChanged, ...bundle.bodiesStored, ...made]);
  const shownNow = await step("what the notes whose text changed show", shows, () => refreshShownBodies(workspaceId, shows.filter((id) => now.has(id))));
  // the merged texts were stored as blobs (the base of the next writes made over them): a permanent delete below keeps them, as it keeps the texts above
  for (const w of shownNow.values()) if (w.row) texts.add(sha256Hex(w.text));

  // 1. a permanent delete: what it erases beyond the rows (the rows and what cascades from them went with the merge); a text a received change names stays
  if (prepared.purging && gone.length) {
    const content = { ...prepared.purging.content, hashes: prepared.purging.content.hashes.filter((h) => !texts.has(h)) };
    await step("the erasing of a permanent delete", gone, () => forgetPurgedNotes(workspaceId, gone, content));
  }

  // 2. the notes whose text, anchors or paragraph rows changed, that were made, or that came back: their own derived rows, from the text they show
  // an anchor row is the expansion of its note's anchors unit (spine/stampedMerge/dbUnits.ts expandAnchorUnits): an anchor that changed changed that unit, so the
  // note is among note_anchor_places' rows; a paragraph row names its note
  const otherNotes = [...of("note_anchor_places"), ...await notesOfBlockRows(workspaceId, of("block_nodes").filter(isUuid))];
  const derive = idsOf([...bodyChanged, ...otherNotes, ...made, ...restored]);
  const { bodies, shown } = await deriveShownText(workspaceId, derive, bodyChanged);
  // after the rows' texts are derived: the names a new paragraph's words and tags arrived with
  await step("the tag names of the paragraphs received", derive, () => matchReceivedTags(workspaceId, prepared.newBlocks));
  await step("the paragraphs of tags renamed, moved or deleted", derive, () => prepared.keepParagraphs());

  // 3. what names a note, or where it is, changed: the links that cross spaces, and the links into it
  if (moved.length) await step("the links of notes that changed space", moved, () => relinkAfterMove(workspaceId, moved));
  const linkedTo = idsOf([...made, ...restored, ...named]);
  await step("the links into notes made, restored or renamed", linkedTo, () => relinkTarget(workspaceId, linkedTo));

  // 4. tags a block save made, and the value types that follow a tag's fields (only rows whose type is no unit)
  const madeTags = made.filter((id) => now.get(id)!.tag);
  await step("the marks of tags a block save made", madeTags, async () => markReceivedAutoTags(workspaceId, await tagsMadeWithTheirMark(workspaceId, madeTags)));
  const tagRows = of("node_tags").map((r) => r.split("/"));
  const tagsChanged = idsOf([...of("content_nodes.tag_schema"), ...[...of(NOTES, "parent"), ...trashed, ...restored].filter((id) => now.get(id)?.tag)]);
  // and the notes whose attributes came in: an attribute taken in a later transaction than the membership that governs its type (a later segment) is typed too
  const tagged = idsOf([...tagRows.map(([n]) => n!), ...of("node_attributes").map((row) => row.slice(0, row.indexOf("/")))]);
  await step("the value types that follow tags", [...tagged, ...tagsChanged], () => retypeGoverned(workspaceId, { nodeIds: tagged, tagIds: tagsChanged }, { unstamped: true }));

  // 5. this node's own: the backup intent and the content hooks of each changed text; then the modules that hear received changes
  const actor = await step("the workspace's owner, the hooks' actor", [], () => ownerOf(workspaceId));
  for (const id of idsOf(bodyChanged)) {
    const n = bodies.get(id);
    if (!n) continue;
    const text = shown.get(id) ?? n.markdown;
    await step("the backup and content hooks of the text", [id], async () => {
      await enqueueBackup({ workspaceId, nodeId: id, markdown: text, message: `RECEIVED: ${n.title}` });
      await receivedText(workspaceId, id, n.title, text, actor);
    });
  }
  // an attribute value set or removed: what a local write of it runs after commit (nodeCommits.ts: the uploads it names, `aliases` re-links, and the modules that
  // hear received changes: the website on `_published`)
  const attributeKeys = [...new Set(of("node_attributes"))].map((row) => ({ nodeId: row.slice(0, row.indexOf("/")), key: row.slice(row.indexOf("/") + 1) })).filter((a) => isUuid(a.nodeId));
  if (attributeKeys.length) {
    // of a note this node holds (an attribute of a note deleted for good went with it); the value as it stands now (null: removed)
    const held = await notesAsTheyAre(workspaceId, attributeKeys.map((a) => a.nodeId));
    const stored = new Map((await db.selectFrom("node_attributes").select(["node_id", "key", "value"]).where("workspace_id", "=", workspaceId)
      .where("node_id", "in", attributeKeys.map((a) => a.nodeId)).execute()).map((r) => [`${r.node_id}/${r.key}`, r.value] as const));
    for (const { nodeId, key } of attributeKeys.sort((x, y) => (x.nodeId + x.key < y.nodeId + y.key ? -1 : 1))) {
      if (!held.has(nodeId)) continue;
      await step(`what follows from the value ${key}`, [nodeId], () => nodeAttributeCommitted({ workspaceId, nodeId, key, value: stored.get(`${nodeId}/${key}`) ?? null, actor }, RECEIVED));
    }
  }
  if (trashed.length) await step("the hooks of notes trashed", trashed, () => nodeLifecycleCommitted({ workspaceId, actor, nodeIds: trashed, change: "trashed" }, RECEIVED));
  if (restored.length) await step("the hooks of notes restored", restored, () => nodeLifecycleCommitted({ workspaceId, actor, nodeIds: restored, change: "restored" }, RECEIVED));
  const seen = idsOf([...hiddenChanged, ...tagRows.map(([n]) => n!)]);
  if (seen.length) await step("the hooks of notes whose visibility changed", seen, () => nodeVisibilityCommitted({ workspaceId, actor, nodeIds: seen }, RECEIVED));
  // a note deleted for good here with no trash first on this node (both came in one bundle): its row is gone, so no hook can ask whether the site showed it; the
  // site's rebuild drops whatever it no longer finds (a request too many costs one push, a missed takedown a leak)
  const audience = moved.length > 0 || gone.length > 0 || of("spaces.capabilities").length > 0;
  if (audience) await step("the hooks of a space's audience", [], () => spaceAudienceCommitted({ workspaceId, actor, ...(gone.length ? { purged: true as const } : {}) }, RECEIVED));

  // an operator the main server removed: what they asked for that waits here for the owner goes with them, by the function the removal itself uses
  // (services/actors.ts removeActor), recorded in this transaction. The queue is this node's own, so no bundle brings the withdrawal.
  await step("the approvals withdrawn with a removed operator", [], () => withdrawWhatTheGoneAskedFor(workspaceId, idsOf(of("actors")), actor));

  // 6. who may read what changed: the epoch, once (the merge moves it too where a note's space followed its tree or a space's shown deletion changed)
  if (audience || of("spaces").length || of("space_members").length) await bumpMembershipEpoch(workspaceId);

  // 7. this node's own log: the events a local write of each change records, marked as received (services/receivedEvents.ts, spine/receivedEvents.ts; batch 4b)
  await step("the events of the received changes", [], async () => appendReceivedEvents(workspaceId,
    await receivedEventsOf(workspaceId, bundle.units, { was, now, made, gone, trashed, restored, moved, hiddenChanged }, prepared.events, mergedReads(workspaceId, snapshots))));
}

/** Of the operators `changed` by the bundle, those with no row left: their held requests are withdrawn (outbox.ts withdrawHeldEffectsOf). */
async function withdrawWhatTheGoneAskedFor(workspaceId: string, changed: readonly string[], owner: ActorCtx): Promise<void> {
  if (changed.length === 0) return;
  const still = new Set((await db.selectFrom("actors").select("id").where("workspace_id", "=", workspaceId).where("id", "in", changed).execute()).map((r) => r.id));
  for (const id of changed.filter((c) => !still.has(c))) {
    await runCascade({ actor: owner, workspaceId, authority: { kind: "principal_admin" }, causeEventId: undefined }, () => withdrawHeldEffectsOf(owner, workspaceId, id));
  }
}

// Only the hooks for received text: upload claims, the local semantic index and taking
// an emptied published note off the static copy. No new backup intent for a projection.
function receivedText(workspaceId: string, nodeId: string, title: string, markdown: string, actor: ActorCtx) {
  return nodeContentCommitted({ workspaceId, nodeId, text: `${title}\n\n${markdown}`, markdown, actor }, RECEIVED);
}

// A complete replay of the same heads stores no unit and emits no event. A base supplied
// with it may still turn an unresolved view into a merge. Do not replay the write.
async function afterBases(workspaceId: string, notes: readonly string[]): Promise<void> {
  const kinds = await shownBodyKinds(workspaceId, notes);
  await showAgain(workspaceId, [...kinds].filter(([, kind]) => kind === "needs-decision").map(([id]) => id));
}

// Versions come after the rows, and a view may be worked out from them (services/noteMerge): work those notes out again.
async function afterHistory(workspaceId: string, notes: readonly string[]): Promise<void> {
  await showAgain(workspaceId, [...(await shownBodyKinds(workspaceId, notesHistoryMayChange(notes))).keys()]);
}

/** How many ids of notes with two heads are read at a time. */
const RECOMPUTE_PAGE = 100;

/**
 * Every stored view worked out again under this build's merge rule, when that rule asks for it (services/noteMerge storedViewsRule) and no pass under it
 * has left every note done: noted in sync_node.shown_views_rule (migration 327), so later starts do nothing; a pass with a failed note is not noted, so
 * the next start tries again. Null when there was nothing to do.
 * Each view is stored again with what follows from a text that changed (links, paragraph rows, content hooks). No write of a unit, so no version, event
 * or stamp. Only notes with two or more heads have a view, so the work grows with those, not with the database. Each note is one short transaction under its workspace's event lock, so saves go on
 * between them; stopped half way, the next pass writes only the rows still different. A note that fails is logged and left as it was.
 *   const done = await recomputeShownViews();   // done?.changed, done?.failed
 */
export async function recomputeShownViews(options: { pageSize?: number; afterNote?: (done: number) => Promise<void> } = {}): Promise<{ notes: number; changed: number; failed: number } | null> {
  const rule = storedViewsRule();
  if (rule === null) return null;
  const node = await db.selectFrom("sync_node").select("shown_views_rule").executeTakeFirst();
  if (node?.shown_views_rule === rule) return null;
  const done = await workOutEveryView(options);
  if (done.failed === 0) await db.updateTable("sync_node").set({ shown_views_rule: rule }).execute();
  return done;
}

/** One pass over the notes with two or more heads. */
async function workOutEveryView(options: { pageSize?: number; afterNote?: (done: number) => Promise<void> } = {}): Promise<{ notes: number; changed: number; failed: number }> {
  const size = options.pageSize ?? RECOMPUTE_PAGE;
  const total = { notes: 0, changed: 0, failed: 0 };
  let after: { workspace_id: string; id: string } | null = null;
  for (;;) {
    const page: Array<{ workspace_id: string; id: string }> = (await sql<{ workspace_id: string; id: string }>`
      SELECT DISTINCT h.workspace_id, h.row_key AS id FROM sync_stamp_heads h
       WHERE h.table_name = 'content_nodes' AND h.field = 'body'
         ${after ? sql`AND (h.workspace_id, h.row_key) > (${after.workspace_id}::uuid, ${after.id})` : sql``}
       ORDER BY h.workspace_id, h.row_key LIMIT ${size}`.execute(db)).rows;
    for (const { workspace_id, id } of page) {
      try {
        total.changed += await withEventTransaction(workspace_id, () => showAgain(workspace_id, [id]));
      } catch (error) {
        total.failed++;
        // the message of an unexpected error can quote the text it was working on: only its kind is logged
        log.warn("shown-views", "a view could not be worked out again", { noteId: id, error: error instanceof Error ? error.name : typeof error });
      }
      total.notes++;
      await options.afterNote?.(total.notes);
    }
    if (page.length < size) return total;
    after = page.at(-1)!;
  }
}

/** Work the views of `waiting` out again; what follows from a text that changed. How many notes show another text. */
async function showAgain(workspaceId: string, waiting: readonly string[]): Promise<number> {
  if (!waiting.length) return 0;
  const before = await shownBodiesOf(workspaceId, waiting);
  const resolved = await refreshShownBodies(workspaceId, waiting, "changed");
  // worked out again to the same text: nothing follows (a bundle sent again changes nothing)
  for (const [id, view] of resolved) if (before.get(id) === view.text) resolved.delete(id);
  if (!resolved.size) return 0;
  const ids = [...resolved.keys()];
  const { bodies } = await deriveShownText(workspaceId, ids, new Set(ids));
  // A needs-decision view displayed the stored head. Only a different text changes
  // what the content hooks see. A repeat finds no waiting view.
  const actor = await ownerOf(workspaceId);
  for (const [id, view] of resolved) {
    const note = bodies.get(id);
    if (note && note.markdown !== view.text) await receivedText(workspaceId, id, note.title, view.text, actor);
  }
  return resolved.size;
}

async function deriveShownText(workspaceId: string, derive: readonly string[], bodyChanged: ReadonlySet<string>) {
  const bodies = await notesAsTheyAre(workspaceId, derive);
  const shown = await shownBodiesOf(workspaceId, derive);
  for (const id of derive) {
    const n = bodies.get(id);
    // a note in the trash whose text did not change keeps the links it had (a trashed source gains none: wikilinkEdges.ts relinkTarget)
    if (!n || (!n.live && !bodyChanged.has(id))) continue;
    // a merged view: its paragraphs are found by the anchors carried onto it (shownBlocksOf), never by positions measured on the winning head's text
    const view = shown.has(id) && shown.get(id) !== n.markdown ? await shownBlocksOf(workspaceId, id) : null;
    await step("the links and paragraph rows of the text", [id], () => deriveFromBody(workspaceId, id, view?.markdown ?? n.markdown, undefined, view?.anchors));
  }

  // 2b. which task of a line two devices each made is read with which (services/tasksStore.ts refreshTwinPairs), after the paragraph rows: which of the two
  // the text shows is a pair's half
  await step("the twin tasks shown as one", [], () => refreshTwinPairs(workspaceId));
  return { bodies, shown };
}

setReceivedDerivation({ before, afterBases, afterHistory, after: (prepared, bundle) => after(prepared as Prepared, bundle) });
