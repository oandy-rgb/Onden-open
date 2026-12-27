// Reading a CHANGE BUNDLE: everything of a workspace's stamped units (every table of stampedMerge/dbUnits.ts UNIT_SOURCES and its JSON keys) that another node does not have yet (docs/research/sync-design-vs-literature-2026-11-16.md, the
// list "before change bundles"; the taking half is `applyChangeBundle` in spine/stampedImport.ts).
//
//   const pages = await readChangeBundle(actor, workspaceId, { content_nodes: { [originA]: 12, [originB]: 3 }, … });   // services/stampedBundle.ts. `have` (a Have, below): per label
//                                                            // and origin, the highest sequence number the receiver holds (readHave of the receiver)
//   const bundle = bundleOf(pages);                                                          // one bundle (all its pages), what applyChangeBundle takes
//
// WHAT A BUNDLE SAYS (every number per label and origin, a Have). `base` is the `have` it was read against; `holds` is what the sender holds at the cut. The bundle has every write of the scope above
// `base` up to `holds` (an overwritten write is not there; the write that overwrote it had seen it) that the reader may read. `upTo` is what the receiver that held
// `base` holds once it took the bundle: `holds`, except below the first write of an origin to a label the bundle WITHHELD because its row is outside the reader's scope (a row of a
// space the reader is not a member of): the receiver's `have` never passes a write it did not get, and the next bundle sends that write again, as soon as the reader
// may read it (I5; stampedBundleWithheld test in mergeSpaceParent.integration.test.ts). The cost: until then, every bundle sends again what that origin wrote after the
// withheld write (taking it again stores nothing). A row that
// has at least one stamp above `base` is sent whole (all its stamps of the scope, saw, meta and the other heads, and every unit's value as text), so the receiver
// can merge it without asking for more. A row that is gone is a tombstone.
//
// THE CUT (why a bundle never skips a write; proved in stampedBundleCut.integration.test.ts on a real Postgres with two connections). A stamp's sequence number is taken
// under the workspace's event-append lock and its clock row (spine/stamps.ts lockClock: sync_lock_clock), both held until the writing transaction ends, and the next
// writer's number is taken only after that lock is free. So in one workspace numbers are taken, and the writes that carry them commit, in number order: a larger number
// never commits before a smaller one, and the stamps a reader sees are exactly those up to the clock's `next_seq - 1`, as long as the cut and the stamps are read in ONE snapshot
// (the caller's withActorReadSnapshot, services/stampedBundle.ts). Reading the cut in another statement than the stamps would break this, in the dangerous order: stamps first, then a cut that a later commit moved.
// The read takes no lock of its own (a read must not make writers wait); the guard is the single snapshot, and the test fails when it is taken away.
//
// THE VERSIONS (history-replication proposal §3.2–§3.4, data shape 12). After the rows, in the same snapshot, every page's `history` carries the versions the receiver
// lacks by the HISTORY LABEL (`note_versions` of a Have: one number per origin, never moved with the others, spine/historyLayer.ts): a version is sent when one of its
// positions is above what the receiver holds of that origin and at most what the sender holds, with its content (a drawing's earlier value as its manifest; its chunks
// are fetched by hash afterwards). A note whose row is new to the receiver brings every version of it. The sender's history number of another origin never passes a
// version it is still waiting for the content of.
//
// WHO MAY ASK. services/stampedBundle.ts: a person who owns the workspace, and the rows are those the owner's snapshot carries. That the asker is a node this workspace admitted
// (sync_origins) is for the transport, a later batch. stampedMergeCallers.guard.test.ts lists the callers: none in the product yet.
// The structure log never leaves a device and is not read here (stampedBundle.guard.test.ts).

import { inTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { FOREIGN_CLOCK_BOUND_MS } from "./stamps.js";
import { SYNC_DATA_SHAPE_VERSION } from "./syncDataShape.js";
import { carriedKeys, readCarriedRows, readStampsOf, snapshotRows, type BundleItem, type ChangeBundle, type ChangeBundlePage, type ScopeFactory } from "./snapshotSql.js";
import { goneOutOfScopeSql, wholeWorkspace, everyBundleKeysSql } from "./snapshotTables.js";
import type { HistoryScope } from "./historyLayer.js";
import { CARRIED_LABELS, GENESIS_STAMP_ORIGIN, UNIT_SOURCES, labelsOf, quote, rowMatchOf, unitTextsSql } from "./stampedMerge/index.js";
import { HISTORY_LABEL, TEXT_HISTORY_LABEL, heldHistory, readBundleHistory, seenParentsOf, splitBodyNotes, waitingFloor, type HistoryItem } from "./historyLayer.js";

/** What a bundle speaks about: every label in CARRIED_LABELS, read at one cut. */
export const BUNDLE_SCOPE = "stamped" as const;
const PAGE_BYTES = 4 * 1024 * 1024;
/** How many rows of a table one statement reads. A chunk costs about one pass over the table (with current statistics the planner reads it whole rather than look up thousands of
 *  keys one by one), so the number of chunks must not grow with a bundle: 200 made reading quadratic (stampedBundleScale.integration.test.ts counts the rows read). */
const CHUNK_ROWS = 10_000;

import { bundleRefused } from "./bundleRefusal.js";
import { contentOf, headerOf, joinPieces, type WirePage } from "./bundlePieces.js";
import { sealedSpacesOf } from "./spaceSealing.js";
import { refreshSenderStatistics } from "./senderStatistics.js";
import { assertInboxEmpty } from "./stampedInbox.js";

/** Every table a bundle reads: the stamps, the other heads, and each carried table (their statistics are made current before the read: senderStatistics.ts). */
const BUNDLE_READ_TABLES: readonly string[] = ["sync_stamps", "sync_stamp_heads", ...new Set(UNIT_SOURCES.map((s) => s.table))];
export { bundleRefused };

/**
 * What a node holds, PER LABEL (every label of CARRIED_LABELS: a table, or a JSON column's keys) and per origin: the highest sequence number up to which it holds that
 * origin's writes to that label, a whole number ≥ 0 (a label or an origin it names nothing of: 0). The `have` of a request for a bundle and the `base`, `upTo` and `holds`
 * of a bundle's header (data shape 6; before it one number per origin, the least over every label). Per label because a label that is carried later starts at 0 without
 * taking every other label of every origin back to 0 (the own-node-transport proposal, PR #1936, §2.2). The genesis origin is nobody's and is dropped.
 *
 *   { "content_nodes": { [originA]: 12, [originB]: 3 }, "spaces": { [originA]: 12 }, … }
 */
export type Have = Readonly<Record<string, Readonly<Record<string, number>>>>;
type MutableHave = Record<string, Record<string, number>>;

/** The labels a Have may name: every carried label, and the history label (spine/historyLayer.ts HISTORY_LABEL: a note's versions, data shape 12), whose numbers move
 *  on their own rule (they follow the versions' content, history-replication proposal §3.3) and are never written with the others (haveOfAll leaves it out). */
const HAVE_LABELS: readonly string[] = [...CARRIED_LABELS, HISTORY_LABEL];
export { HISTORY_LABEL };

/** `have` as a Have, checked: an object of labels (HAVE_LABELS), each an object of origins and whole numbers ≥ 0. The form before data shape 6 (one number per origin) is refused
 *  with its own code, never read as labels (`bundle_have_per_origin`); anything else is `bundle_bad_have`. */
export function normalizeHave(have: unknown): MutableHave {
  const bad = (why: string) => bundleRefused("bundle_bad_have", `what the receiver holds is an object of carried labels, each an object of origins and whole numbers (${why})`, 400);
  if (have === null || typeof have !== "object" || Array.isArray(have)) throw bad("not an object");
  const out: MutableHave = {};
  for (const [label, of] of Object.entries(have)) {
    if (typeof of === "number") throw bundleRefused("bundle_have_per_origin", "what the receiver holds is per label since data shape 6, not one number per origin: the older node has to be upgraded first", 400);
    if (!HAVE_LABELS.includes(label)) throw bad("a label a bundle does not carry");
    if (of === null || typeof of !== "object" || Array.isArray(of)) throw bad("a label that is not an object");
    const per: Record<string, number> = {};
    for (const [origin, n] of Object.entries(of)) {
      if (!origin || !Number.isSafeInteger(n) || (n as number) < 0) throw bad("a number that is not a whole number");
      if (origin !== GENESIS_STAMP_ORIGIN) per[origin] = n as number;
    }
    out[label] = per;
  }
  return out;
}

/** What `have` says of one origin's writes to one label: its own keys only (review of PR #1907, round 1, point 12: `x["constructor"]` is Object's function). Absent: undefined. */
export function haveAt(have: Have, label: string, origin: string): number | undefined {
  const of = Object.hasOwn(have, label) ? have[label]! : undefined;
  return of && Object.hasOwn(of, origin) ? of[origin]! : undefined;
}

/** Every origin a Have names, in any label. */
export const originsOf = (have: Have): Set<string> => new Set(Object.values(have).flatMap((of) => Object.keys(of)));

/** The rows of sync_origins (each origin's `have`, per label) and this node's own origin up to `cut`, as one Have over every carried label: what this node holds. */
function haveOfRows(rows: readonly { origin: string; have: Readonly<Record<string, number>> }[], own: { node: string; cut: number }): MutableHave {
  return Object.fromEntries(CARRIED_LABELS.map((label) => [label, { ...Object.fromEntries(rows.map((r) => [r.origin, r.have[label] ?? 0])), [own.node]: own.cut }]));
}

/**
 * What this node holds of the scope, per label and origin, as the `have` of a request for a bundle: its own origin up to the clock's last number in every label (it holds
 * everything it wrote), and each origin it accepts up to what it took of each label (sync_origins.have, per label since migration 206). Read in the caller's transaction.
 */
export async function readHave(workspaceId: string): Promise<MutableHave> {
  const own = (await snapshotRows<{ node_id: string; next_seq: string | null }>(
    `SELECT n.node_id, c.next_seq::text FROM sync_node n LEFT JOIN sync_clock c ON c.workspace_id = $1 WHERE n.singleton`, [workspaceId])).rows[0];
  if (!own) throw new Error("this database has no node id yet");
  const rows = (await snapshotRows<{ origin: string; have: Record<string, number> }>(`SELECT origin, have FROM sync_origins WHERE workspace_id = $1`, [workspaceId])).rows;
  const cut = Number(own.next_seq ?? 1) - 1;
  return { ...haveOfRows(rows, { node: own.node_id, cut }), [HISTORY_LABEL]: await historyAskedOf(workspaceId, rows, { node: own.node_id, cut }) };
}

/**
 * What this node holds of each origin's versions (the history label, proposal §3.3): THE ONE RULE for what a bundle says its sender holds (readBundlePages), and,
 * with what a text-only node has taken, for what it asks for (historyAskedOf). Its own origin up to its last number (a version of
 * its own is minted with its content, migration 220's commit check); every other origin as far as it wrote (sync_origins.have's history label; absent: 0, also on a
 * node that joined before data shape 22, so its first bundle asks for every version again). A former id of this node (a `self-restore` row) is one of those rows:
 * its history label is written when it is made (sync_renew_node_id, migration 313) and never read from its other labels, which grow when others send back rows of that
 * id (heldOfFormer is about rows). Never past a version that is still waiting for its content (historyLayer.ts heldHistory).
 */
async function historyHeldOf(workspaceId: string, rows: readonly { origin: string; have: Readonly<Record<string, number>> }[], own: { node: string; cut: number }): Promise<Record<string, number>> {
  const stored = Object.fromEntries(rows.map((r) => [r.origin, r.have[HISTORY_LABEL] ?? 0]));
  return { ...heldHistory(stored, await waitingFloor(workspaceId)), [own.node]: own.cut };
}

/**
 * From which number of each origin this node asks for versions: what a request says (readHave) and what a receiver checks a bundle against (spine/stampedImport.ts
 * checkBundleAgainstNode). That is what it holds (historyHeldOf), and on a node that keeps the text history only also the texts it has taken
 * (TEXT_HISTORY_LABEL): the drawings' versions below that number it leaves out by its own choice.
 */
export async function historyAskedOf(workspaceId: string, rows: readonly { origin: string; have: Readonly<Record<string, number>> }[], own: { node: string; cut: number }): Promise<Record<string, number>> {
  if ((await historyTaken(workspaceId)) !== "body") return historyHeldOf(workspaceId, rows, own);
  return historyHeldOf(workspaceId, rows.map((r) => ({ origin: r.origin, have: { [HISTORY_LABEL]: Math.max(r.have[HISTORY_LABEL] ?? 0, r.have[TEXT_HISTORY_LABEL] ?? 0) } })), own);
}

/** Which versions this node takes from a change bundle (the history label, proposal §3.3): every one (`all`), the texts only (`body`: the browser version that keeps the
 *  text history only, §10 question 4), none (`null`) while a snapshot's history part is arriving, or, after it was given up or never came (`missing`), only the
 *  versions that go with the heads (`heads`: spine/historyLayer.ts). A history part arriving compares what it received with the snapshot's digest, and a version a
 *  bundle brought would make it differ. Only `all` moves the history label: a node that
 *  leaves the drawings out never holds them, so it never says it does (`body` moves TEXT_HISTORY_LABEL instead), and `heads` moves neither. */
export async function historyTaken(workspaceId: string): Promise<HistoryScope | "heads" | null> {
  const join = await db.selectFrom("sync_join").select(["state", "history_state", "history_scope"]).where("workspace_id", "=", workspaceId).executeTakeFirst();
  if (!join) return "all"; // the root of the workspace's history: it was never joined
  if (join.state !== "done") return null;
  if (join.history_state === "done") return join.history_scope as HistoryScope;
  return join.history_state === "missing" || join.history_state === "given_up" ? "heads" : null;
}

/**
 * How far this node holds the writes of an id it had itself before it was restored (a `self-restore` row of sync_origins): the least over the carried labels the row
 * NAMES. Migration 213 wrote such a row for the labels that existed then (19); a label carried since (migration 215's four, batch 5's eight) is absent from a row written
 * before it, and the old id wrote nothing to it (it took a new id before that label existed), so absent is not 0 here (review round 1, A2: the least over EVERY carried label made every such
 * row 0, and every stamp of the old id "beyond" it). A row that names no carried label holds 0. What a snapshot names as `former`, and its source's bound for those stamps.
 */
export function heldOfFormer(have: Readonly<Record<string, number>>): number {
  const named = CARRIED_LABELS.filter((l) => Object.hasOwn(have, l));
  return named.length === 0 ? 0 : Math.min(...named.map((l) => have[l]!));
}
/** The ids this node had before it was restored and renewed (the `self-restore` rows of sync_origins, migration 213; written by scripts/lib/renewNodeId.sql only), each
 *  held as heldOfFormer says: the one reader of them. What a snapshot names as `former` (services/stampedSnapshot.ts); the main server's own ids besides its id now
 *  (spine/actorsInBundles.ts); the test ending's former ids of a node (test/helpers/stampedEnding.ts). */
export async function formerIdsOf(workspaceId: string): Promise<Record<string, number>> {
  const rows = (await snapshotRows<{ origin: string; have: Record<string, number> }>(
    `SELECT origin, have FROM sync_origins WHERE workspace_id = $1 AND vouched_by = 'self-restore' ORDER BY origin`, [workspaceId])).rows;
  return Object.fromEntries(rows.map((r) => [r.origin, heldOfFormer(r.have)]));
}
/** The `sync_origins.have` of an origin held up to `n` for every label a bundle carries (the stamped ones: never the history label, whose number follows the versions). */
export const haveOfAll = (n: number): Record<string, number> => Object.fromEntries(CARRIED_LABELS.map((l) => [l, n]));

/** How many other origins a snapshot may name besides its source and its former ids (StampedPage.brought): one per device that sent the source writes, and one more
 *  per restore of one of them; the same bound as for former ids (spine/stampedImport.ts), far past any workspace this is for. A source that holds more refuses to make
 *  a snapshot (services/stampedSnapshot.ts), a joiner refuses a snapshot that names more. */
export const MAX_BROUGHT_ORIGINS = 32;

/**
 * How far a stamp of `origin` to `label` may go when the source brought that origin: the number the source holds of it for that label. A label a snapshot carries and a
 * bundle does not (spine/snapshotTables.json `content_nodes.collection_views`) has no number of its own: its stamps travel only in snapshots, so a node holds them of an origin
 * no further than the least it held of that origin's carried labels when it joined (and that only grows); the least is the bound. The one rule, for the joiner's check of each
 * stamp (checkPage) and the source's check of what it holds before it offers a snapshot (services/stampedSnapshot.ts `snapshotSourceNode`).
 */
export function broughtBound(have: Have, label: string, origin: string): number {
  if (CARRIED_LABELS.includes(label)) return haveAt(have, label, origin) ?? 0;
  return Math.min(...CARRIED_LABELS.map((l) => haveAt(have, l, origin) ?? 0));
}

/**
 * Of `keys`, rows of `src` that are not in the table (gone, or never made here), those the reader's scope leaves out by what they name (snapshotTables.ts
 * `goneOutOfScopeSql`, the one rule the snapshot follows too). Such a row is withheld like one that is there (I5): a position taken off a card of a space the reader is
 * not in must not reach the reader when putting it down did not.
 */
async function goneOutOfScope(src: (typeof UNIT_SOURCES)[number], workspaceId: string, keys: readonly string[], scopeOf: ScopeFactory): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const params: unknown[] = [workspaceId];
  const out = goneOutOfScopeSql(src.label, "g.key", scopeOf(params));
  if (out === "false") return new Set();
  const r = await snapshotRows<{ key: string }>(`SELECT g.key FROM unnest($${params.push(keys)}::text[]) AS g(key) WHERE ${out}`, params);
  return new Set(r.rows.map((x) => x.key));
}

/** Which of `keys` are rows of the table at all (in or out of the reader's scope). */
async function rowsPresent(src: (typeof UNIT_SOURCES)[number], workspaceId: string, keys: string[]): Promise<Set<string>> {
  const m = rowMatchOf(src, keys);
  const params: unknown[] = [workspaceId];
  return new Set((await snapshotRows<{ id: string }>(`SELECT ${m.idSql("t")} AS id FROM "${src.table}" t WHERE ${m.match("t", params)} AND ${m.workspace("t", "$1")}`, params)).rows.map((r) => r.id));
}

const sizeOf = (item: BundleItem | HistoryItem) => new TextEncoder().encode(JSON.stringify(item)).length;

/**
 * Every stamp of `workspaceId`'s content_nodes units that the receiver (holding `have`) does not have, as pages of one bundle. At least one page, even when nothing is new: it says what
 * the sender holds. MUST run inside the read snapshot of the caller (services/stampedBundle.ts `readChangeBundle` opens it, as the actor's, and gives `scopeOf`: the rows the bundle may carry
 * are the rows the actor's snapshot carries, so a node joined by snapshot is never sent a row its snapshot left out).
 */
export async function readBundlePages(workspaceId: string, have: Have, scopeOf: ScopeFactory, options: {
  pageBytes?: number;
  /** labels sent WHOLE, genesis rows included (a label carried after the receiver joined: realignedLabels below) */
  realign: readonly string[];
  /** which device the bundle is for, so that records sent again go on from where the last bundle to it stopped (historyLayer.ts seenParentsOf) */
  to: string | null;
  /** test seam: runs between the read of the cut and the read of the stamps (stampedBundleCut.integration.test.ts commits a write there) */
  afterCut?: () => Promise<void>;
}): Promise<ChangeBundlePage[]> {
  const base = normalizeHave(have);
  const realign = realignedLabels(options.realign);
  const budget = options.pageBytes ?? PAGE_BYTES;
  if (!inTransaction()) throw new Error("a bundle is read inside one read snapshot that the caller opened (services/stampedBundle.ts)");
  await refreshSenderStatistics(BUNDLE_READ_TABLES); // a node without autovacuum plans this read on statistics a server would have (spine/senderStatistics.ts)
  {
    await snapshotRows(`SELECT set_config('TimeZone', 'UTC', true)`);
    const node = (await snapshotRows<{ node_id: string }>(`SELECT node_id FROM sync_node WHERE singleton`)).rows[0]?.node_id;
    if (!node) throw new Error("this database has no node id yet");
    if ((await snapshotRows(`SELECT 1 FROM sync_join WHERE workspace_id = $1 AND state = 'joining'`, [workspaceId])).rows.length > 0) {
      throw bundleRefused("bundle_sender_joining", "this workspace is being filled from a snapshot; it has nothing to send yet");
    }
    // a bundle half taken (spine/stampedInbox.ts): this node may hold stamps beyond its `have`, and would send them as its own knowledge; once it is taken, the read goes on
    await assertInboxEmpty(workspaceId);
    // one snapshot: the cut and the stamps are read at the same moment (see the header)
    const cut = Number((await snapshotRows<{ next_seq: string }>(`SELECT next_seq FROM sync_clock WHERE workspace_id = $1`, [workspaceId])).rows[0]?.next_seq ?? 1) - 1;
    const origins = (await snapshotRows<{ origin: string; have: Record<string, number> }>(`SELECT origin, have FROM sync_origins WHERE workspace_id = $1`, [workspaceId])).rows;
    // the receiver holds more of THIS node than it ever made: this node was restored from an older copy and has written the same numbers again with other content. Nothing it sends can be told from news; it must not send (the way out is a new node id, a later batch)
    if (Object.keys(base).some((label) => (haveAt(base, label, node) ?? 0) > cut)) throw bundleRefused("bundle_sender_restored", "the receiver holds writes of this node that this node never made: it was restored from an older copy");
    const holds: MutableHave = { ...haveOfRows(origins, { node, cut }), [HISTORY_LABEL]: await historyHeldOf(workspaceId, origins, { node, cut }) };
    /** per label and origin, the first write of it this bundle withholds (its row is outside the reader's scope) */
    const withheld: MutableHave = {};
    await options.afterCut?.();

    const pages: ChangeBundlePage[] = [];
    let items: BundleItem[] = [];
    let history: HistoryItem[] = [];
    let bytes = 0;
    const header = { layer: "changes" as const, dataShape: SYNC_DATA_SHAPE_VERSION, workspaceId, scope: BUNDLE_SCOPE, sender: node, cut, base, upTo: holds, holds, sealing: await sealedSpacesOf(workspaceId), realign };
    const flush = () => { if (items.length || history.length) { pages.push({ ...header, pages: 0, page: pages.length + 1, items, history }); items = []; history = []; bytes = 0; } };
    /** per label and origin, the largest number among the stamps and heads the bundle sends: a node can hold writes of an origin past its `have` of it (a bundle it took stopped
     *  its `upTo` below a write it withheld, I5, and still carried the later ones), and it sends what it holds, so `holds` covers them (or the next node refuses its
     *  bundle for ever: bundle_stamp_beyond_cut; found by stampedSawThreeNodes.integration.test.ts, three nodes relaying). `upTo` stays what is held without a gap. */
    const sent: MutableHave = {};
    const add = (item: BundleItem) => {
      const size = sizeOf(item);
      if (bytes + size > budget) flush();
      for (const st of item.kind === "row" ? item.stamps : [item.stamp]) for (const w of [st, ...st.heads]) {
        if (w.origin === GENESIS_STAMP_ORIGIN) continue;
        const of = (sent[st.label] ??= {});
        of[w.origin] = Math.max(of[w.origin] ?? 0, w.seq);
      }
      items.push(item); bytes += size;
    };

    /** the notes whose row this bundle sends: the bases their body heads name go with them (spine/historyLayer.ts THE BASES) */
    const notesSent: string[] = [];
    for (const src of UNIT_SOURCES) {
      const labels = labelsOf(src);
      // the rows of this table that have at least one stamp (of the row or of a key of its JSON columns) the receiver does not hold: found in ONE pass over the
      // table's stamps, then read CHUNK_ROWS rows at a time (a query per chunk that looked for "the next 200 after the last" rescanned every stamp each time: quadratic)
      // and the rows every bundle carries (snapshotTables.ts everyBundle)
      const every = everyBundleKeysSql(src.table);
      const changed = (await snapshotRows<{ row_key: string }>(
        `SELECT s.row_key FROM (
           SELECT row_key, table_name, origin, seq FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[])
           UNION ALL SELECT row_key, table_name, origin, seq FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[])) s
          WHERE (s.origin <> 'genesis' AND s.seq > COALESCE(($3::jsonb -> s.table_name ->> s.origin)::bigint, 0)) OR s.table_name = ANY($4::text[])${every ? ` OR s.row_key IN (${every})` : ""}
          GROUP BY s.row_key ORDER BY s.row_key COLLATE "C"`, [workspaceId, labels, JSON.stringify(base), realign])).rows.map((r) => r.row_key);
      for (let at = 0; at < changed.length; at += CHUNK_ROWS) {
        const keys = changed.slice(at, at + CHUNK_ROWS);
        const rows = await readCarriedRows(src.table, workspaceId, rowMatchOf(src, keys), unitTextsSql(src), scopeOf);
        const present = await rowsPresent(src, workspaceId, keys);
        // the rows a reader of the whole workspace would be sent: one of them this reader is not sent is WITHHELD (a row that never travels is in neither)
        const carriable = await carriedKeys(src.table, workspaceId, rowMatchOf(src, keys), () => wholeWorkspace());
        const stamps = await readStampsOf(workspaceId, keys.flatMap((rowKey) => labels.map((label) => ({ label, rowKey }))));
        const byRow = new Map<string, typeof stamps>();
        for (const st of stamps) (byRow.get(st.rowKey) ?? byRow.set(st.rowKey, []).get(st.rowKey)!).push(st);
        const goneOut = await goneOutOfScope(src, workspaceId, keys.filter((k) => !rows.has(k) && !present.has(k)), scopeOf);
        /** a row of the scope's reader may not read: its stamps are not sent, and `upTo` stops below the first of each origin the receiver lacks */
        const withhold = (own: typeof stamps) => {
          for (const st of own) for (const w of [st, ...st.heads]) {
            if (w.origin === GENESIS_STAMP_ORIGIN || w.seq <= (haveAt(base, st.label, w.origin) ?? 0)) continue;
            const of = (withheld[st.label] ??= {});
            of[w.origin] = Math.min(of[w.origin] ?? Infinity, w.seq);
          }
        };
        for (const key of keys) {
          const own = byRow.get(key) ?? [];
          const row = rows.get(key);
          if (row) {
            add({ kind: "row", table: src.label, values: row.v, stamps: own, texts: row.texts });
            if (src.table === "content_nodes") notesSent.push(key);
          }
          else if (present.has(key)) {
            if (carriable.has(key)) withhold(own);
          } else if (goneOut.has(key)) {
            // gone, and it names a note, space or person this node holds that the reader may not read: withheld as it was while it was there (goneOutOfScope)
            withhold(own);
          } else {
            // a row that is not in the table: gone for good (its tombstone, and keys of its JSON columns its delete had not held), or never made here because it hangs
            // on a note this node does not hold (rule 4.9, dbRows.ts): its stamps travel all the same, so every node holds the same writes. A row that IS in the table and
            // out of the reader's scope is withheld (above), and so is a gone row that names what the reader may not read (goneOutOfScope). A gone row whose scope
            // only a column that nothing keeps decided (a subscription's space) cannot be judged any more and is sent; a per-space bundle (#1769) must decide its own rule for those.
            for (const st of own) add({ kind: "life", table: st.label, stamp: st, shredded_key: null });
          }
        }
      }
    }
    // the versions the receiver lacks by the history label, after the rows (spine/historyLayer.ts): in this same snapshot, so with this same cut
    // An item or a history item that would take its page past the budget starts the next page (a text of a note may be millions of characters): a page is at most the
    // budget, or one item alone. So only a unit that is by itself past the receiver's limit per page can be refused, and that one is cut into pieces (bundlePieces.ts)
    const versions = await readBundleHistory(workspaceId, scopeOf, { base: base[HISTORY_LABEL] ?? {}, holds: holds[HISTORY_LABEL]! }, (item) => {
      const size = sizeOf(item);
      if (bytes + size > budget) flush();
      history.push(item); bytes += size;
    }, notesSent);
    if (Object.keys(versions.withheld).length) withheld[HISTORY_LABEL] = versions.withheld;
    flush();
    if (pages.length === 0) pages.push({ ...header, pages: 0, page: 1, items: [], history: [] });
    // what the receiver holds after the bundle: never past a write it withheld (I5), label by label (a write withheld in one table does not hold the others back)
    const receiverHolds = Object.fromEntries(Object.entries(holds).map(([label, of]) => [label,
      Object.fromEntries(Object.entries(of).map(([o, n]) => { const w = haveAt(withheld, label, o); return [o, w === undefined ? n : Math.min(n, w - 1)]; }))]));
    // what the sender holds covers every stamp it sends (`sent`, above), label by label; its own origin stays at the cut
    const held: MutableHave = Object.fromEntries(Object.entries(holds).map(([label, of]) => [label, { ...of }]));
    for (const [label, of] of Object.entries(sent)) for (const [o, n] of Object.entries(of)) if (o !== node) { const h = (held[label] ??= {}); h[o] = Math.max(h[o] ?? 0, n); }
    // in the header, so the same on every page: an earlier build ignores a header key it does not know (spine/bodyParents.ts THE WIRE)
    const seenParents = await seenParentsOf(pages.flatMap((p) => p.history), { notes: await splitNotes(workspaceId, scopeOf), of: `${node}/${workspaceId}/${options.to ?? ""}` });
    return pages.map((p) => ({ ...p, holds: held, upTo: receiverHolds, pages: pages.length, ...(seenParents.length ? { seenParents } : {}) }));
  }
}

/** The notes this reader may read whose body holds two heads here: their views are worked out from the versions' records (historyLayer.ts seenParentsOf). */
async function splitNotes(workspaceId: string, scopeOf: ScopeFactory): Promise<string[]> {
  const split = await splitBodyNotes(workspaceId);
  const notes = UNIT_SOURCES.find((u) => u.table === "content_nodes")!;
  return split.length === 0 ? [] : [...await carriedKeys("content_nodes", workspaceId, rowMatchOf(notes, split), scopeOf)];
}

/**
 * A label carried LATER than the receiver joined (a version that adds a table to UNIT_SOURCES after a device joined) holds, on each of the two nodes, rows that only
 * carry genesis stamps: each node gave its rows the genesis stamp when it took up the label (sync_genesis_pass), and genesis stamps never travel by themselves
 * (the `changed` read above skips them). So that label is REALIGNED once between the two (own-node transport §2.11, last part; N3): one bundle each way that
 * carries every row of the label, its genesis stamps with it. The merge core does the rest (stampedMerge/README 「一個單位怎麼合」): the same genesis value on both
 * is one head, not a conflict; two different genesis values both stay, a conflict a person sees; a row only one node had is made on the other, and the receiver lists
 * it (services/labelRealign.ts). Who decides which labels: the centre, from the labels the device's snapshot carried (sync_peers.served_labels, A3).
 * The labels, checked (each one a bundle carries, each once) and sorted, as a bundle's header names them; empty for an ordinary bundle.
 */
export function realignedLabels(labels: unknown): string[] {
  const bad = (why: string) => bundleRefused("bundle_malformed", `the labels a bundle realigns are a list of carried labels, each once (${why})`, 422);
  if (!Array.isArray(labels)) throw bad("not a list");
  if (!labels.every((l): l is string => typeof l === "string" && CARRIED_LABELS.includes(l))) throw bad("a label a bundle does not carry");
  if (new Set(labels).size !== labels.length) throw bad("a label twice");
  return [...labels].sort();
}

/**
 * The rows a realigning bundle (its `realign` labels) would MAKE here: rows of those labels the sender holds at genesis (every head of their `*` is a genesis stamp:
 * the sender had the row before it carried the label) that this node does not hold. Row keys, per label (a label with none is absent). Read in the caller's
 * transaction or read snapshot, before the bundle is taken: they are the rows the owner is shown as 「多出來的列」 (services/labelRealign.ts). A row made on the sender
 * after it carried the label is no such row: it has a real creation and would have reached this node by an ordinary bundle as well.
 */
export async function realignExtras(workspaceId: string, bundle: Pick<ChangeBundle, "realign" | "items">): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const label of bundle.realign) {
    const src = UNIT_SOURCES.find((s) => s.label === label);
    if (!src) continue; // a JSON column's label: its rows are its table's
    const keys = bundle.items.flatMap((item) => {
      if (item.kind !== "row" || item.table !== label) return [];
      const star = item.stamps.filter((st) => st.field === "*");
      return star.length > 0 && star.every((st) => st.origin === GENESIS_STAMP_ORIGIN && st.heads.every((h) => h.origin === GENESIS_STAMP_ORIGIN)) ? [star[0]!.rowKey] : [];
    });
    if (keys.length === 0) continue;
    const present = await rowsPresent(src, workspaceId, keys);
    const extra = keys.filter((k) => !present.has(k)).sort();
    if (extra.length) out[label] = extra;
  }
  return out;
}

/** Of `extras` (realignExtras' answer), the rows that ARE here now: after the take, a row the bundle carried and this node had deleted since it took the label up
 *  stays deleted (the delete wins), so it is no row the other node added here. Read in the caller's transaction. */
export async function realignExtrasMade(workspaceId: string, extras: Readonly<Record<string, readonly string[]>>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [label, keys] of Object.entries(extras)) {
    const src = UNIT_SOURCES.find((s) => s.label === label);
    if (!src || keys.length === 0) continue;
    const present = await rowsPresent(src, workspaceId, [...keys]);
    const made = keys.filter((k) => present.has(k));
    if (made.length) out[label] = made;
  }
  return out;
}

/** The pages of one bundle, put together. Refused when they are not the pages of one bundle (another header, a page missing or twice). */
export function bundleOf(pages: readonly WirePage[]): ChangeBundle {
  const first = pages[0];
  if (!first) throw bundleRefused("bundle_no_pages", "a bundle has at least one page", 422);
  const header = headerOf(first);
  const seen = new Set<number>();
  const text = JSON.stringify(header);
  for (const p of pages) {
    const { page } = p;
    contentOf(p);
    if (JSON.stringify(headerOf(p)) !== text) throw bundleRefused("bundle_pages_differ", "the pages are not of one bundle", 422);
    if (!Number.isInteger(page) || page < 1 || page > header.pages || seen.has(page)) throw bundleRefused("bundle_pages_differ", "a page number is missing or twice", 422);
    seen.add(page);
  }
  if (seen.size !== header.pages) throw bundleRefused("bundle_page_missing", "a page of the bundle did not arrive", 409);
  const ordered = joinPieces([...pages].sort((a, b) => a.page - b.page));
  return { ...header, items: ordered.flatMap((p) => p.items), history: ordered.flatMap((p) => p.history) };
}

/**
 * How many rows hold a write of this node (`own`) that a receiver holding `held` (a Have; a label it does not name is held up to 0) does not hold: the same rule
 * readBundlePages uses to find a bundle's changed rows, for one origin, so it counts the rows with news that the next bundle to that receiver carries (not the ones every bundle carries). A row counts once however often
 * it changed. What a device has not sent to its centre yet (services/peerSchedule.ts unsentOf).
 *    await unsentRowsOf(workspaceId, own, { content_nodes: { [own]: 40 } })   // 3
 */
export async function unsentRowsOf(workspaceId: string, own: string, held: Have): Promise<number> {
  const numbers = CARRIED_LABELS.map((label) => haveAt(held, label, own) ?? 0);
  // only stamps past the least held of any label can be news: the index on (workspace_id, origin, seq) finds them without the rest
  const least = Math.min(...numbers);
  const row = (await snapshotRows<{ n: string }>(
    `SELECT count(*)::text AS n FROM (
       SELECT DISTINCT s.table_name, s.row_key FROM (
         SELECT table_name, row_key, seq FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq > $3
         UNION ALL SELECT table_name, row_key, seq FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2 AND seq > $3) s
       WHERE s.seq > COALESCE(($4::jsonb -> s.table_name ->> $2)::bigint, 0)) x`, [workspaceId, own, least, JSON.stringify(held)])).rows[0];
  return Number(row?.n ?? 0);
}

/**
 * Why writes of this node cannot be sent, found out from this node's own data (the structure is the same for every reason: one entry per reason, with how many writes and the numbers a screen needs).
 * Three reasons make a node's local history not fit as it is (docs: stampedMerge/README.md "收不進去"); all three have ONE way out, a new node id and the unsent writes stamped again with the time now,
 * which is not part of this batch. Today only `clock_ahead` can be worked out here: the node's own stamps whose clock reading is past the bound a receiver accepts. `restored` (a receiver holds more of this
 * node than it made: `bundle_sender_restored`) and `gap` (the receiver's `have` is behind what this node keeps: `bundle_gap`) are known only when a peer refuses, and nothing keeps that answer yet.
 */
type Unsendable = { reason: "clock_ahead" | "restored" | "gap"; writes: number;
  /** `clock_ahead`: the time (ms) from which a receiver takes them, by the receiver's own clock: the latest reading less the bound. */
  takenFrom?: number };
export async function readUnsendable(workspaceId: string, nowWall: number = Date.now()): Promise<Unsendable[]> {
  const node = (await snapshotRows<{ node_id: string }>(`SELECT node_id FROM sync_node WHERE singleton`)).rows[0]?.node_id;
  if (!node) return [];
  const r = (await snapshotRows<{ n: string; top: string | null }>(
    `SELECT count(DISTINCT seq)::text AS n, max(hlc_wall)::text AS top FROM (
       SELECT seq, hlc_wall FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND hlc_wall > $3
       UNION ALL SELECT seq, hlc_wall FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2 AND hlc_wall > $3) x`, [workspaceId, node, nowWall + FOREIGN_CLOCK_BOUND_MS])).rows[0]!;
  return Number(r.n) > 0 ? [{ reason: "clock_ahead", writes: Number(r.n), takenFrom: Number(r.top) - FOREIGN_CLOCK_BOUND_MS }] : [];
}
