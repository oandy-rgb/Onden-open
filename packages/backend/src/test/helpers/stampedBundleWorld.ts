// Nodes that write for a while and then exchange change bundles (spine/stampedBundle.ts, spine/stampedImport.ts applyChangeBundle), for the tests of batch 2b-1.
// A "peer" is one database (a RealNode of this process, or null: the database this process has, which is how the worker process of the two-process test uses them)
// with the owner of the shared workspace and the routes a person writes through. The generator is seeded and writes through the REAL routes (creates, titles, bodies,
// moves that may close a cycle once two nodes have made theirs, reorders, trash, undelete, permanent delete, the same id made again), so what is exchanged is what the triggers
// stamped. (The pure simulator's generators, helpers/stampedSim/, speak units, not routes; they cannot drive a database.)
import { liveNodeSql } from "../../spine/nodeSql.js";
import { keyBetween } from "@onden/markdown/contract";
import { q, withTransaction } from "../../db.js";
import { readChangeBundle } from "../../services/stampedBundle.js";
import { HISTORY_LABEL, readHave, bundleOf, type Have } from "../../spine/stampedBundle.js";
import { admitSyncNode, applyChangeBundle } from "../../spine/stampedImport.js";
import { compareDigests, type ChangeBundle, type TableDigest } from "../../spine/snapshotSql.js";
import type { ActorCtx } from "../../types.js";
import { onNode, type RealNode } from "./distSim/realNode.js";
import { inSeedOrder, makeRng, type Rng } from "./distSim/rng.js";
import { expectSameStoredForm } from "./canonicalStore.js";
import { buildSourceWorld, capture, fillFrom, replicatedDigestAs, headsOfWorkspace, makeCaller, openNode, outOfScopeIds, stampsOfWorkspace } from "./stampedWorld.js";
import { DERIVED_PER_NODE_COLUMNS, comparedSql, type DerivedColumns } from "../../spine/snapshotTables.js";
import { setModulesOn } from "./setModulesOn.js";
import { localNodeId, stampTransaction } from "../../spine/stamps.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import { CARRIED_LABELS, UNIT_SOURCES, quote, rowMatchOf } from "../../spine/stampedMerge/dbUnits.js";
import { holdWhatHangsOnOwnPurge, readWhatHangsOnOwnPurge } from "../../spine/stampedMerge/dbRows.js";
import { exchanged, knownPeer, markIfOtherProcess } from "./stampedEnding.js";
import { recording, type Step } from "./operationTrace.js";

export type Peer = { name: string; node: RealNode | null; ws: string; owner: ActorCtx; space: string; call: ReturnType<typeof makeCaller> };

export const peerOf = (name: string, node: RealNode | null, world: { ws: string; owner: ActorCtx; spaceA: string }): Peer => {
  const p: Peer = { name, node, ws: world.ws, owner: world.owner, space: world.spaceA, call: tracedCall(name, makeCaller(world.owner)) };
  knownPeer(p); // the ending names a node by the peer a test made for it (helpers/stampedEnding.ts)
  return p;
};

/** A route call as `peer`, recorded while a random test draws (helpers/operationTrace.ts). */
function tracedCall(peer: string, call: ReturnType<typeof makeCaller>): ReturnType<typeof makeCaller> {
  return async (method, path, body) => {
    const trace = recording();
    if (!trace) return call(method, path, body);
    const step = await trace.add({ k: "call", peer, method, path, ...(body === undefined ? {} : { body }), ...aheadNow() }) as Extract<Step, { k: "call" }>;
    try {
      const out = await call(method, path, body);
      if (method === "POST" && typeof out?.id === "string") trace.made(step, out.id);
      return out;
    } catch (error) {
      const status = / → (4\d\d): /.exec((error as Error).message)?.[1];
      if (status) trace.refused(step, Number(status), error as Error);
      throw error;
    }
  };
}

type Note = { id: string; title: string; parent_id: string | null; deleted: boolean; inTrashWith: boolean; order_key: string | null; markdown: string; space_id: string | null };

/** The title of a note made of a task line the long mode wrote (`hot`). The generator does not pick one: one line can end as two tasks of one title,
 *  which a seeded pick cannot tell apart. */
const TASK_NOTE = " no\\. [0-9]+$";

/** The live and trashed notes this peer holds that people made (not tags, not the system's), in the order of their titles (inSeedOrder: every seeded pick
 *  below chooses from rows ordered by a name the run gave them, never by an id the server made, so one seed replays the same writes). */
async function notesOf(p: Peer): Promise<Note[]> {
  return inSeedOrder((await q<Note>(
    `SELECT id::text, title, parent_id::text, (deleted_at IS NOT NULL) AS deleted, (trashed_with IS NOT NULL) AS "inTrashWith", order_key, markdown, space_id::text FROM content_nodes
      WHERE workspace_id = $1 AND node_type = 'content' AND source_type = 'manual' AND title !~ $2`, [p.ws, TASK_NOTE])).rows, (n) => n.title);
}

/** `Date.now()` of this process runs `offsetMs` ahead while `fn` runs (the stamps of a node whose clock is wrong). */
export async function withClockAhead<T>(offsetMs: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => real() + offsetMs;
  clockAhead += offsetMs;
  try { return await fn(); } finally { Date.now = real; clockAhead -= offsetMs; }
}
let clockAhead = 0;
const aheadNow = (): { aheadMs?: number } => (clockAhead ? { aheadMs: clockAhead } : {});

const uuidFrom = (rng: Rng): string => { const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rng.next() * 16).toString(16)).join(""); return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`; };

/** `trace`: each write is appended as one line naming what was picked by its name (never an id), with " → refused" when the route said no: the
 *  sequence a seed draws, which two runs of one seed must repeat (seedReplay.integration.test.ts). `hot`: writes go to a few notes far
 *  more than to the rest, as a person's do (`zipfPick`), and a long note is edited rather than only appended to (longRun.longrun.test.ts). `ownSpace`: the notes of its own a write picks (`mine`) are only
 *  those in the peer's space; the workspace also holds the friend's note, which the owner may not write (writeEachOp, where a refusal is not part of the run). */
export type WriteOptions = { weights?: Partial<Record<Op, number>>; ids?: () => string; trace?: string[]; ownSpace?: boolean; hot?: boolean };
export type Op = "create" | "title" | "body" | "move" | "reorder" | "trash" | "undelete" | "purge" | "recreate"
  | "attr" | "unattr" | "tagMake" | "tagShared" | "tagApart" | "tag" | "untag" | "point" | "unpoint" | "schemaKey" | "row" | "touch";
/** The writes of the other tables (batch 2b-2a) are off by default, so a seed of an earlier test draws the same writes as before; `ALL_TABLES` turns them on. */
const DEFAULT_WEIGHTS: Record<Op, number> = { create: 18, title: 16, body: 16, move: 14, reorder: 10, trash: 8, undelete: 3, purge: 6, recreate: 5,
  attr: 0, unattr: 0, tagMake: 0, tagShared: 0, tagApart: 0, tag: 0, untag: 0, point: 0, unpoint: 0, schemaKey: 0, row: 0, touch: 0 };
/** Weights that also write attributes (set, unset), tags (made, applied, removed, a key of a tag's schema set or removed: a JSON key unit), pointers (made, removed),
 *  and a note's touch (its `updated_at` moved with no other unit: what a canvas save with no title, a board's card move or a function reference's change does).
 *  `tagShared` (issue #2553): a tag of a name any peer may pick, so two nodes make one tag apart; `tagApart` (issue #2562): the same under an id the node mints,
 *  at the top or under another tag, so two nodes make two live tags of one name. Each changed what an older seed draws from these weights. */
export const ALL_TABLES: Partial<Record<Op, number>> = { attr: 12, unattr: 5, tagMake: 3, tagShared: 3, tagApart: 3, tag: 10, untag: 5, point: 8, unpoint: 4, schemaKey: 8, row: 16, touch: 6 };
/** The key a seeded pick orders tags by (inSeedOrder). A title alone no longer tells two live tags apart: `tagApart` makes `apart-tag-0`/`-1` on each node,
 *  so after an exchange a node holds two of one name (PROPS_SEED=493080108 drew two and the `moduleSettings` row pick threw). Their ids then decide, and
 *  those the seed decides too: `tagApart` hands the route an id `newId` drew from the rng (uuidFrom), and the route keeps it (routes/tags.ts createTag).
 *  Every other tag has a title of its own (the world's `world-tag`, `<peer>-tag-<n>`, `shared-tag-<n>`, one per name: derivedIdName), so the server's id
 *  behind it never decides. Titles sort as before (the "\n" sorts below every character of a name), so a seed that had no two of one name draws the same. */
const tagKey = (t: { id: string; title: string }): string => `${t.title}\n${t.id}`;
const ATTR_KEYS = ["status", "rating", "colour"];
/** The notes this peer purged, with the title each had: a recreate picks among them by title. */
const purgedIds = new WeakMap<Peer, Array<{ id: string; title: string }>>();
/** Titles are unique per peer name on each database for the whole run (a slug is derived from a title and must stay unique among a space's notes; test stampedBundleSlugs
 *  covers a collision; and a seeded pick orders notes by title). Kept per database and name, not per Peer object: a test may make two Peers of one name on one node. */
const counters = new Map<RealNode | null, Map<string, number>>();
const nextN = (p: Peer): number => {
  const mine = counters.get(p.node) ?? new Map<string, number>();
  counters.set(p.node, mine);
  const n = (mine.get(p.name) ?? 0) + 1;
  mine.set(p.name, n);
  return n;
};
/** The notes that existed when the world was built: set by `markWorld`. */
const WORLD_NOTES = new Set<string>();
/** The notes that have rows in tables a bundle does not carry yet (attributes, edges, pointers, positions, tags, blocks): the generator leaves them alone for the writes that would cascade or derive. */
export async function markWorld(p: Peer): Promise<void> {
  const ids = await onNode(p.node, async () => (await q<{ id: string }>(
    `SELECT DISTINCT id::text FROM (
       SELECT node_id AS id FROM node_attributes UNION ALL SELECT source_node_id FROM node_edges UNION ALL SELECT target_node_id FROM node_edges
       UNION ALL SELECT parent_id FROM note_pointers UNION ALL SELECT target_id FROM note_pointers UNION ALL SELECT node_id FROM node_positions
       UNION ALL SELECT node_id FROM node_tags UNION ALL SELECT note_id FROM block_nodes UNION ALL SELECT note_id FROM block_anchors) x WHERE id IS NOT NULL`)).rows.map((r) => r.id));
  for (const id of ids) WORLD_NOTES.add(id);
}

/** Zipf: the note of rank k is picked 1/k as often as the first. The rank is the order of the ids the generator drew (world notes, whose ids are random,
 *  come after by title), not of titles, so a rename keeps a note's rank. Ids are drawn at random, so a new note can land ahead of older ones and push them
 *  down: writes stay on a few notes, but which few drifts as notes are made, and one note's own history grows less than a fixed hot set would give. */
function zipfPick(rng: Rng, notes: readonly Note[]): Note {
  const ranked = [...notes].sort((a, b) => Number(WORLD_NOTES.has(a.id)) - Number(WORLD_NOTES.has(b.id)) || (WORLD_NOTES.has(a.id) ? inOrder(a.title, b.title) : inOrder(a.id, b.id)));
  let left = rng.next() * ranked.reduce((sum, _, i) => sum + 1 / (i + 1), 0);
  return ranked.find((_, i) => (left -= 1 / (i + 1)) < 0) ?? ranked[ranked.length - 1]!;
}
const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** As many lines as a long note of the long mode grows to; past it an edit rewrites one line. */
const HOT_LINES = 40;

/** `count` random writes by `peer`, as the owner, through the routes. A route that refuses (a cycle, a purge of a note that is not in the trash) is part of the run: it is skipped. Returns what was done. */
export async function writeFor(peer: Peer, rng: Rng, count: number, options: WriteOptions = {}): Promise<Record<Op, number>> {
  const done = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, 0])) as Record<Op, number>;
  const weights = { ...DEFAULT_WEIGHTS, ...options.weights };
  const bag = (Object.keys(weights) as Op[]).flatMap((op) => Array<Op>(weights[op] ?? 0).fill(op));
  const newId = options.ids ?? (() => uuidFrom(rng));
  const say = (line: string) => { options.trace?.push(`${peer.name}: ${line}`); };
  const note = (notes: readonly Note[]): Note => (options.hot ? zipfPick(rng, notes) : rng.pick([...notes]));
  // the long mode: every fourth line written is a task (a line the database keeps an anchor for)
  const edited = (markdown: string, written: string, i: number): string => {
    const line = options.hot && i % 4 === 0 ? `- [ ] ${written} no. ${nextN(peer)} {task}` : written;
    const lines = markdown.split("\n");
    if (!options.hot || lines.length < HOT_LINES) return `${markdown}\n${line}`;
    lines[rng.int(lines.length)] = line;
    return lines.join("\n");
  };
  await onNode(peer.node, async () => {
    for (let i = 0; i < count; i++) {
      const op = rng.pick(bag);
      const notes = await notesOf(peer);
      // live as the product reads it: a note in the trash with a note above it (the 4.9 view, migration 300) refuses writes as a deleted one does
      const live = notes.filter((n) => !n.deleted && !n.inTrashWith), trashed = notes.filter((n) => n.deleted && !WORLD_NOTES.has(n.id));
      // trash and purge only what the generator made: a note of the world has attributes, edges, pointers and positions, which cascade away with it, and a bundle carries no tombstones of those tables yet
      const mine = live.filter((n) => !WORLD_NOTES.has(n.id) && (!options.ownSpace || n.space_id === peer.space));
      let line = "";
      try {
        if (op === "create" || (live.length === 0 && op !== "recreate")) {
          const parent = live.length && rng.chance(0.6) ? note(live) : null;
          const title = `${peer.name} ${nextN(peer)}`;
          line = `create "${title}" under ${parent ? `"${parent.title}"` : "the top"}`;
          await peer.call("POST", "/api/nodes", { id: newId(), title, markdown: `# ${peer.name} ${i}\n\nfirst`, space_id: peer.space, ...(parent ? { parent_id: parent.id } : {}) });
          done.create++;
        } else if (op === "title" && mine.length) {
          const n = note(mine), title = `${peer.name} title ${nextN(peer)}`;
          line = `title "${n.title}" → "${title}"`;
          await peer.call("PATCH", `/api/nodes/${n.id}`, { title });
          done.title++;
        } else if (op === "body" && mine.length) {
          const n = note(mine);
          line = `body "${n.title}"`;
          await peer.call("PATCH", `/api/nodes/${n.id}`, { markdown: edited(n.markdown, `${peer.name} line ${i}`, i) });
          done.body++;
        } else if (op === "move" && mine.length && live.length > 1) {
          const n = note(mine), target = rng.chance(0.2) ? null : note(live.filter((x) => x.id !== n.id));
          line = `move "${n.title}" under ${target ? `"${target.title}"` : "the top"}`;
          await peer.call("PATCH", `/api/nodes/${n.id}`, { parent_id: target?.id ?? null });
          done.move++;
        } else if (op === "reorder" && live.length > 1) {
          const n = note(live), other = note(live.filter((x) => x.id !== n.id));
          line = `reorder "${n.title}" after "${other.title}"`;
          await peer.call("PATCH", `/api/nodes/${n.id}`, { order_key: keyBetween(other.order_key, null) });
          done.reorder++;
        } else if (op === "trash" && mine.length) {
          const n = note(mine);
          line = `trash "${n.title}"`;
          await peer.call("DELETE", `/api/nodes/${n.id}`);
          done.trash++;
        } else if (op === "undelete" && trashed.length) {
          const n = note(trashed);
          line = `undelete "${n.title}"`;
          await peer.call("POST", `/api/nodes/${n.id}/undelete`);
          done.undelete++;
        } else if (op === "purge" && trashed.length) {
          const n = note(trashed);
          line = `purge "${n.title}"`;
          const preview = await peer.call("GET", `/api/nodes/${n.id}/purge-preview`);
          const ids = (preview.ids ?? preview.notes?.map((x: { id: string }) => x.id) ?? [n.id]) as string[];
          await peer.call("POST", `/api/nodes/${n.id}/purge`, { expected_ids: ids });
          const titleOf = new Map(notes.map((x) => [x.id, x.title]));
          purgedIds.set(peer, [...(purgedIds.get(peer) ?? []), ...ids.map((id) => ({ id, title: titleOf.get(id) ?? id }))]);
          done.purge++;
        } else if (op === "touch" && live.length) {
          // the statement services/functionRefs.ts touchTag and services/boardWrites.ts run on the note (migration 295: its `touched` unit carries the time)
          const n = note(live);
          line = `touch "${n.title}"`;
          await writeAsOwner(peer, `UPDATE content_nodes SET updated_at = now() WHERE id = $1 AND workspace_id = $2`, [n.id, peer.ws]);
          done.touch++;
        } else if (op === "attr" && mine.length) {
          const n = note(mine), key = rng.pick(ATTR_KEYS), value = `${peer.name} ${nextN(peer)}`;
          line = `attr "${n.title}" ${key} = "${value}"`;
          await peer.call("PUT", `/api/nodes/${n.id}/attributes/${key}`, { value });
          done.attr++;
        } else if (op === "unattr" && mine.length) {
          const withAttr = inSeedOrder((await q<{ node_id: string; title: string; key: string }>(
            // a value of a note that is not in the trash: the route refuses to change a trashed note's values, as `attr` writes only live notes' (`mine`)
            `SELECT a.node_id::text, n.title, a.key FROM node_attributes a JOIN content_nodes n ON n.id = a.node_id WHERE a.workspace_id = $1 AND a.source = 'ui' AND a.key = ANY($2::text[]) AND n.deleted_at IS NULL`,
            [peer.ws, ATTR_KEYS])).rows, (x) => `${x.title}\n${x.key}`);
          if (withAttr.length) {
            const x = rng.pick(withAttr);
            line = `unattr "${x.title}" ${x.key}`;
            await peer.call("DELETE", `/api/nodes/${x.node_id}/attributes/${x.key}`);
            done.unattr++;
          }
        } else if (op === "tagMake") {
          const name = `${peer.name}-tag-${nextN(peer)}`;
          line = `tagMake "${name}"`;
          await peer.call("POST", "/api/tags", { name });
          done.tagMake++;
        } else if (op === "tagShared") {
          // a name every peer may pick (no peer's name in it): two nodes that each make it as the owner before they exchange make ONE tag (derivedIdName.tag, issue #2553);
          // where this node holds it already the route refuses (409), which is part of the run
          const name = `shared-tag-${rng.int(2)}`;
          line = `tagShared "${name}"`;
          await peer.call("POST", "/api/tags", { name });
          done.tagShared++;
        } else if (op === "tagApart") {
          // a name every peer may pick, under an id this node mints (a device without its actor id, or whose derived id is taken: issue #2562), at the top or
          // under a tag the generator made: two nodes that each make one hold two live tags of one name, both kept, the later shown as "name (2)"
          // (services/tagShownNames.ts). Where this node holds a live one of the name there the route refuses (409), which is part of the run
          const parents = inSeedOrder((await q<{ id: string; title: string }>(
            `SELECT id::text, title FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title ~ '-tag-' AND deleted_at IS NULL`, [peer.ws])).rows, tagKey);
          const parent = parents.length && rng.chance(0.3) ? rng.pick(parents) : null;
          const name = `apart-tag-${rng.int(2)}`;
          line = `tagApart "${name}" under ${parent ? `"${parent.title}"` : "the top"}`;
          await peer.call("POST", "/api/tags", { id: newId(), name, ...(parent ? { parent_id: parent.id } : {}) });
          done.tagApart++;
        } else if ((op === "tag" || op === "untag" || op === "schemaKey") && mine.length) {
          const tags = inSeedOrder((await q<{ id: string; title: string }>(
            `SELECT id::text, title FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title ~ '-tag-' AND deleted_at IS NULL`, [peer.ws])).rows, tagKey);
          if (tags.length) {
            const tag = rng.pick(tags);
            if (op === "tag") {
              const n = note(mine);
              line = `tag "${n.title}" with "${tag.title}"`;
              await peer.call("PUT", `/api/nodes/${n.id}/tags/${tag.id}`);
              done.tag++;
            } else if (op === "untag") {
              const on = inSeedOrder((await q<{ node_id: string; title: string }>(
                `SELECT nt.node_id::text, n.title FROM node_tags nt JOIN content_nodes n ON n.id = nt.node_id WHERE nt.tag_id = $1`, [tag.id])).rows, (x) => x.title);
              if (on.length) {
                const x = rng.pick(on);
                line = `untag "${x.title}" of "${tag.title}"`;
                await peer.call("DELETE", `/api/nodes/${x.node_id}/tags/${tag.id}`);
                done.untag++;
              }
            } else {
              const schema = (await q<{ s: Record<string, unknown> | null }>(`SELECT tag_schema AS s FROM content_nodes WHERE id = $1`, [tag.id])).rows[0]?.s ?? {};
              const key = rng.pick(["due", "owner", "size"]);
              const next = { ...schema };
              // always a change (a write that changes nothing takes no stamp): remove the key, or give it the other type, or add it
              const was = (next[key] as { type?: string } | undefined)?.type;
              if (was && rng.chance(0.4)) delete next[key]; else next[key] = { type: was === "text" ? "number" : was === "number" ? "text" : rng.pick(["text", "number"]) };
              line = `schemaKey "${tag.title}" ${key} = ${JSON.stringify(next[key] ?? null)}`;
              // a local write of the column (the json trigger stamps it key by key); the schema route takes only its own top-level keys, which is not what is driven here.
              // A person's write, as the route's mutate stamps it: a write outside every root has no author and may not settle a conflict (migration 221)
              await writeAsOwner(peer, `UPDATE content_nodes SET tag_schema = $2::jsonb WHERE id = $1`, [tag.id, JSON.stringify(next)]);
              done.schemaKey++;
            }
          }
        } else if (op === "point" && live.length > 1) {
          // the prefix names the pointer: an unpoint picks among pointers by it (their ids are the server's)
          // every third one is at the top (no parent, issue #2615): by its number, so a seed draws the same from the rng either way
          const target = note(live), picked = note(live.filter((x) => x.id !== target.id)), n = nextN(peer), prefix = `${peer.name} pointer ${n}`;
          const parent = n % 3 === 0 ? null : picked;
          line = `point "${prefix}": "${target.title}" under ${parent ? `"${parent.title}"` : "the top"}`;
          await peer.call("POST", "/api/pointers", { target_id: target.id, parent_id: parent?.id ?? null, display_prefix: prefix });
          done.point++;
        } else if (op === "unpoint") {
          const ptrs = inSeedOrder((await q<{ id: string; display_prefix: string | null }>(
            `SELECT id::text, display_prefix FROM note_pointers WHERE workspace_id = $1`, [peer.ws])).rows, (x) => x.display_prefix ?? "");
          if (ptrs.length) {
            const x = rng.pick(ptrs);
            line = `unpoint "${x.display_prefix ?? ""}"`;
            await peer.call("DELETE", `/api/pointers/${x.id}`);
            done.unpoint++;
          }
        } else if (op === "row") {
          line = `row ${await writeOtherRow(peer, rng, mine) ?? "nothing"}`;
          if (!line.endsWith("nothing")) done.row++;
        } else if (op === "recreate" && (purgedIds.get(peer) ?? []).length) {
          const gone = rng.pick(inSeedOrder(purgedIds.get(peer)!, (x) => x.title)), title = `${peer.name} again ${nextN(peer)}`;
          line = `recreate "${gone.title}" as "${title}"`;
          await peer.call("POST", "/api/nodes", { id: gone.id, title, markdown: `again ${i}`, space_id: peer.space });
          purgedIds.set(peer, purgedIds.get(peer)!.filter((x) => x.id !== gone.id));
          done.recreate++;
        }
        if (line) say(line);
      } catch (error) {
        // the route refused it (a cycle, a note that is not in the trash, a parent that is gone): part of the run. Anything else is a broken generator, not a refusal
        // (a catch-all here hid for a round that the direct writes to the feeds and mutes all threw: PR #1778 round 2, docs/agents/mistakes.md)
        if (!/ → 4\d\d: /.test((error as Error).message)) throw error;
        say(`${line} → refused`);
      }
    }
  });
  return done;
}

/**
 * One random write, straight to a row, of a table no route of this world reaches (the routes are a module's, or need a second person): a card's position, a space's name or one
 * of its switches, a member's permission, a feed, a mute, a calendar, a person's module settings, a key of a function reference's config, a module switch. A local write in one
 * stamped transaction, which the table's stamp trigger stamps like any other (the service rules of these tables are not what is tested here). Returns whether it wrote.
 */
/** One write of each of `ops` through the generator, as `peer`; returns what was done (a run that must reach every table asserts each is 1). The ops that write a note
 *  of the generator's own (a value, a tag, a pointer) need one the owner can write: when the random writes before left none live in the peer's space (all trashed or
 *  purged; the world's note in the friend's space is no note the owner may write: seed 451643100), one is made first, through the route, as writeEachRowKind does for a card.
 *  `unattr` and `unpoint` are not drawn: a removal needs a row the owner may remove, and a random pick among the workspace's rows can land on one it may not write (or find none):
 *  a pointer whose parent an earlier random write trashed is refused (403: removing a pointer is a write on its parent, and a trashed note takes none; seed 915801145).
 *  So `unattr` puts one value on that note of its own and removes it, and `unpoint` makes one note of its own, points it under that note and removes that pointer,
 *  each through the routes, removing the row it just made; every seed reaches both. `point` is not drawn either: the random one picks among all the workspace's live
 *  notes, and the friend's note is one the owner may not even read (404: issue #2621), so it makes one note of its own and points it under that note.
 *  The ops left to the generator pick only notes in the peer's space (`ownSpace`). With `mustWrite` (a caller that counts on each op writing once), one of them that
 *  writes nothing (a refusal, or nothing to pick) throws, with what it drew; without it (a trash, a purge or an untag may find nothing), it counts 0. */
export async function writeEachOp(peer: Peer, rng: Rng, ops: readonly Op[], trace?: string[], options: { mustWrite?: boolean } = {}): Promise<Partial<Record<Op, number>>> {
  const done: Partial<Record<Op, number>> = {};
  const none = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, 0])) as Record<Op, number>;
  const ownLive = async () => inSeedOrder((await q<{ id: string; title: string }>(
    // live as the product reads it: not deleted, and not in the trash with a note above it (the 4.9 view, migration 300), where a write is refused
    `SELECT id::text, title FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND node_type = 'content' AND source_type = 'manual' AND ${liveNodeSql()}`,
    [peer.ws, peer.space])).rows.filter((r) => !WORLD_NOTES.has(r.id)), (r) => r.title);
  const ensureOwn = () => onNode(peer.node, async () => {
    if ((await ownLive()).length) return;
    const title = `${peer.name} ${nextN(peer)}`;
    await peer.call("POST", "/api/nodes", { id: uuidFrom(rng), title, markdown: "for the writes each op makes once", space_id: peer.space });
    trace?.push(`${peer.name}: create "${title}" under the top (one of its own for the writes each op makes once)`);
  });
  await ensureOwn();
  for (const op of ops) {
    if (op !== "unattr" && op !== "unpoint" && op !== "point") {
      const drawn: string[] = [];
      done[op] = (await writeFor(peer, rng, 1, { weights: { ...none, [op]: 1 }, trace: drawn, ownSpace: true }))[op];
      trace?.push(...drawn);
      // a skipped write the caller counts on would show only as a 0 in the count, far from why
      if (options.mustWrite && done[op] !== 1) throw new Error(`writeEachOp: ${peer.name}'s ${op} wrote nothing (${drawn.join("; ") || "nothing to pick"})`);
      continue;
    }
    await ensureOwn(); // a trash or purge drawn before may have taken it
    if (op === "point") {
      done.point = await onNode(peer.node, async () => {
        // a new note as the target: no pointer can sit at (that note, this target) yet, which a random `point` before may have made of two older notes
        const parent = (await ownLive())[0], title = `${peer.name} ${nextN(peer)}`, prefix = `${peer.name} pointer ${nextN(peer)}`;
        await peer.call("POST", "/api/nodes", { id: uuidFrom(rng), title, markdown: "for the point", space_id: peer.space });
        trace?.push(`${peer.name}: create "${title}" under the top (for the point)`);
        const target = (await ownLive()).find((n) => n.title === title)!;
        await peer.call("POST", "/api/pointers", { target_id: target.id, parent_id: parent.id, display_prefix: prefix });
        trace?.push(`${peer.name}: point "${prefix}": "${title}" under "${parent.title}"`);
        return 1;
      });
      continue;
    }
    if (op === "unpoint") {
      done.unpoint = await onNode(peer.node, async () => {
        // a new note as the target: no pointer can sit at (that note, this target) yet, which a random `point` before may have made of two older notes
        const parent = (await ownLive())[0], title = `${peer.name} ${nextN(peer)}`, prefix = `${peer.name} pointer ${nextN(peer)}`;
        await peer.call("POST", "/api/nodes", { id: uuidFrom(rng), title, markdown: "for the unpoint", space_id: peer.space });
        trace?.push(`${peer.name}: create "${title}" under the top (for the unpoint)`);
        const target = (await ownLive()).find((n) => n.title === title)!;
        const made = await peer.call("POST", "/api/pointers", { target_id: target.id, parent_id: parent.id, display_prefix: prefix });
        trace?.push(`${peer.name}: point "${prefix}": "${title}" under "${parent.title}" (for the unpoint)`);
        await peer.call("DELETE", `/api/pointers/${made.id}`);
        trace?.push(`${peer.name}: unpoint "${prefix}"`);
        return 1;
      });
      continue;
    }
    done.unattr = await onNode(peer.node, async () => {
      const n = (await ownLive())[0], key = ATTR_KEYS[0], value = `${peer.name} ${nextN(peer)}`;
      await peer.call("PUT", `/api/nodes/${n.id}/attributes/${key}`, { value });
      trace?.push(`${peer.name}: attr "${n.title}" ${key} = "${value}" (for the unattr)`);
      await peer.call("DELETE", `/api/nodes/${n.id}/attributes/${key}`);
      trace?.push(`${peer.name}: unattr "${n.title}" ${key}`);
      return 1;
    });
  }
  return done;
}

/** One direct row write of each kind (writeOtherRow), as `peer`: a run that must reach every table does this once besides its random writes. Returns the kinds that wrote nothing
 *  (a kind with nothing to change: no function reference, no second person). */
export async function writeEachRowKind(peer: Peer, rng: Rng, trace?: string[]): Promise<string[]> {
  return onNode(peer.node, async () => {
    const own = async () => (await notesOf(peer)).filter((n) => !n.deleted && !WORLD_NOTES.has(n.id));
    // a card needs a live note of this node's own: when the random writes trashed them all, make one (through the route, like any other note)
    if (!(await own()).length) await peer.call("POST", "/api/nodes", { id: uuidFrom(rng), title: `${peer.name} ${nextN(peer)}`, markdown: "for a card", space_id: peer.space });
    const mine = await own();
    const idle: string[] = [];
    for (const kind of ROW_KINDS) {
      const what = await writeOtherRow(peer, rng, mine, kind);
      if (what) trace?.push(`${peer.name}: row ${what}`); else idle.push(kind);
    }
    return idle;
  });
}

const ROW_KINDS = ["position", "spaceName", "capability", "member", "feed", "mute", "calendar", "moduleSettings", "config", "moduleSwitch",
  // the tables a snapshot carried with genesis stamps only (migrations 236, 237)
  "pref", "review", "focus", "suggestion", "binding", "operator"] as const;
/** Whose turn each row kind is, kept per database and peer name as the title counters are: a node a test opens starts at the first kind, so a seed draws the same
 *  writes whatever ran before it in its file. (Kept per name alone, the turns of an earlier test's "B" carried into the next test's "B", and a seed of the
 *  star-order test drew other writes in one in-file order: issue #2621.) */
const ROW_TURNS = new Map<RealNode | null, Map<string, number>>();
/** Forget whose turn each row kind is on every database: only the database of this process (node null), which every test shares, still holds turns of an earlier test. */
export function resetRowTurns(): void { ROW_TURNS.clear(); }
/** A local write as the owner, in one stamped transaction (what mutate gives a root write; a stamped table refuses a write without one), on the database this
 *  process is on (wrap it in `onNode`). Returns the rows the statement touched. */
export const writeAsOwner = async (peer: Peer, sql: string, params: unknown[]): Promise<number> => {
  await recording()?.add({ k: "sql", peer: peer.name, sql, params, ...aheadNow() });
  return withTransaction(() => withEventTransaction(peer.ws, async () => {
    await stampTransaction(peer.ws, peer.owner.id, { system: false, notAPerson: false });
    return (await q(sql, params)).rowCount ?? 0;
  }));
};
/** A permanent delete of notes as this node's own purge makes it (services/nodeTrash.ts purgeRows), in one stamped transaction: it hands the delete what it holds of
 *  the rows that hang on them (stampedMerge/dbRows.ts holdWhatHangsOnOwnPurge: the delete's `seen` names them, migration 275), then deletes the rows. Returns how
 *  many notes went. */
export const purgeAsOwner = async (peer: Peer, ids: readonly string[]): Promise<number> => {
  await recording()?.add({ k: "purge", peer: peer.name, ids: [...ids], ...aheadNow() });
  return withTransaction(() => withEventTransaction(peer.ws, async () => {
    await stampTransaction(peer.ws, peer.owner.id, { system: false, notAPerson: false });
    await holdWhatHangsOnOwnPurge(peer.ws, ids, await readWhatHangsOnOwnPurge(peer.ws, ids));
    return (await q(`DELETE FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [peer.ws, [...ids]])).rowCount ?? 0;
  }));
};
async function writeOtherRow(peer: Peer, rng: Rng, mine: Note[], only?: (typeof ROW_KINDS)[number]): Promise<string | null> {
  const n = nextN(peer), owner = peer.owner.id;
  // what was written, named for a trace (WriteOptions.trace), or null when the statement touched no row
  const one = async (what: string, sql: string, params: unknown[]) => ((await writeAsOwner(peer, sql, params)) > 0 ? what : null);
  // the kinds take turns (each peer goes through all ten every ten row writes), so a run with a handful of row writes per peer reaches every table; what is written is random
  const turns = ROW_TURNS.get(peer.node) ?? new Map<string, number>();
  ROW_TURNS.set(peer.node, turns);
  const turn = turns.get(peer.name) ?? 0;
  if (!only) turns.set(peer.name, turn + 1);
  switch (only ?? ROW_KINDS[turn % ROW_KINDS.length]!) {
    case "position": {
      if (!mine.length) return null;
      const node = rng.pick(mine);
      const placed = (await q(`SELECT 1 FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [node.id])).rows.length > 0;
      if (placed && rng.chance(0.2)) return one(`position "${node.title}" off`, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [node.id]); // a card that is placed is sometimes taken off
      const [x, y] = [rng.int(500), rng.int(500)];
      return one(`position "${node.title}" ${x},${y}`, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', $2, $3, $4)
                         ON CONFLICT (node_id, surface) DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y`, [node.id, x, y, peer.ws]);
    }
    case "spaceName": return one(`spaceName ${n}`, `UPDATE spaces SET name = $2 WHERE id = $1`, [peer.space, `${peer.name} space ${n}`]);
    case "capability": {
      const [cap, on] = [rng.pick(["publish", "comments", "tasks"]), rng.chance(0.5)];
      return one(`capability ${cap} ${on}`, `UPDATE spaces SET capabilities = capabilities || jsonb_build_object($2::text, $3::boolean) WHERE id = $1`, [peer.space, cap, on]);
    }
    case "member": {
      const other = inSeedOrder((await q<{ id: string; name: string }>(`SELECT id::text, name FROM actors WHERE workspace_id = $1 AND type = 'human' AND id <> $2`, [peer.ws, owner])).rows, (a) => a.name)[0];
      if (!other) return null;
      const permission = rng.pick(["view", "suggest", "edit"]);
      return one(`member "${other.name}" ${permission}`, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, $3) ON CONFLICT (space_id, actor_id) DO UPDATE SET permission = EXCLUDED.permission`,
        [peer.space, other.id, permission]);
    }
    case "feed": {
      const feeds = inSeedOrder((await q<{ id: string; title: string }>(`SELECT id::text, title FROM rss_subscriptions WHERE workspace_id = $1`, [peer.ws])).rows, (f) => f.title);
      const title = `${peer.name} feed ${n}`;
      if (feeds.length && rng.chance(0.6)) { const f = rng.pick(feeds); return one(`feed "${f.title}" → "${title}"`, `UPDATE rss_subscriptions SET title = $2 WHERE id = $1`, [f.id, title]); }
      return one(`feed "${title}" made`, `INSERT INTO rss_subscriptions (workspace_id, space_id, title, url) VALUES ($1, $2, $3, $4)`, [peer.ws, peer.space, title, `https://feeds.example/${peer.name}/${n}`]);
    }
    case "mute": {
      const mutes = inSeedOrder((await q<{ id: string; keyword: string }>(`SELECT id::text, keyword FROM rss_mutes WHERE workspace_id = $1`, [peer.ws])).rows, (m) => m.keyword);
      if (mutes.length && rng.chance(0.3)) { const m = rng.pick(mutes); return one(`mute "${m.keyword}" off`, `DELETE FROM rss_mutes WHERE id = $1`, [m.id]); }
      const keyword = `${peer.name}-word-${n}`;
      return one(`mute "${keyword}"`, `INSERT INTO rss_mutes (workspace_id, actor_id, keyword, expires_at) VALUES ($1, $2, $3, now() + interval '30 days')`, [peer.ws, owner, keyword]);
    }
    case "calendar": {
      const cals = inSeedOrder((await q<{ id: string; name: string }>(`SELECT id::text, name FROM external_calendars WHERE workspace_id = $1`, [peer.ws])).rows, (c) => c.name);
      const name = `${peer.name} cal ${n}`;
      if (cals.length && rng.chance(0.6)) {
        const c = rng.pick(cals), enabled = rng.chance(0.5);
        return one(`calendar "${c.name}" → "${name}" ${enabled}`, `UPDATE external_calendars SET name = $2, enabled = $3 WHERE id = $1`, [c.id, name, enabled]);
      }
      return one(`calendar "${name}" made`, `INSERT INTO external_calendars (id, workspace_id, actor_id, name, color, url_ciphertext, url_host) VALUES (gen_random_uuid(), $1, $2, $3, '#336699', '\\x'::bytea, 'calendars.example')`,
        [peer.ws, owner, name]);
    }
    case "moduleSettings": {
      const tag = inSeedOrder((await q<{ id: string; title: string }>(`SELECT id::text, title FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND deleted_at IS NULL`, [peer.ws])).rows, tagKey)[0];
      if (!tag) return null;
      const size = rng.int(5);
      return one(`moduleSettings "${tag.title}" ${size}`, `INSERT INTO actor_module_settings (actor_id, tag_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (actor_id, tag_id) DO UPDATE SET settings = EXCLUDED.settings`,
        [owner, tag.id, JSON.stringify({ size, by: peer.name })]);
    }
    case "config": {
      // a reference is named by its function, its instance and what holds it (a tag or note by title, a space or a block by kind: their names carry no seed)
      const refs = inSeedOrder((await q<{ id: string; name: string }>(
        `SELECT r.id::text, r.function_id || '/' || r.instance || '/' || COALESCE(h.title, CASE WHEN r.holder_space_id IS NOT NULL THEN 'space' ELSE 'block' END) AS name
           FROM function_refs r LEFT JOIN content_nodes h ON h.id = r.holder_node_id WHERE r.workspace_id = $1`, [peer.ws])).rows, (r) => r.name);
      if (!refs.length) return null;
      const [r, key] = [rng.pick(refs), rng.pick(["limit", "sort", "group"])];
      return one(`config "${r.name}" ${key}`, `UPDATE function_refs SET config = config || jsonb_build_object($2::text, $3::text) WHERE id = $1`, [r.id, key, `${peer.name}${n}`]);
    }
    case "moduleSwitch": {
      const id = rng.pick(["rss", "website", "calendar", "canvas"]);
      return one(`moduleSwitch ${id}`, `UPDATE workspaces SET modules_off = CASE WHEN modules_off ? $2 THEN modules_off - $2 ELSE modules_off || to_jsonb($2::text) END WHERE id = $1`, [peer.ws, id]);
    }
    case "pref": {
      const [key, value] = [rng.pick(["navLayout", "theme", "palette"]), `${peer.name}-${n}`];
      return one(`pref ${key} ${value}`, `INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (actor_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [owner, key, JSON.stringify(value)]);
    }
    case "review": {
      if (!mine.length) return null;
      const [card, due] = [rng.pick(mine), `2026-12-${String(1 + rng.int(28)).padStart(2, "0")}`];
      return one(`review "${card.title}" ${due}`, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, $4)
                         ON CONFLICT (node_id, actor_id) DO UPDATE SET previous_state = review_states.state, state = EXCLUDED.state, updated_at = now()`,
        [peer.ws, card.id, owner, JSON.stringify({ due, by: peer.name, reps: n })]);
    }
    case "focus": {
      // a running record is named by its sentence, which every record the generator starts is given (a record of the world is ended)
      const running = inSeedOrder((await q<{ id: string; note: string }>(`SELECT id::text, COALESCE(note, '') AS note FROM focus_sessions WHERE actor_id = $1 AND ended_at IS NULL`, [owner])).rows, (f) => f.note)[0];
      if (running) return one(`focus "${running.note}" ended`, `UPDATE focus_sessions SET ended_at = now(), note = $2, updated_at = now() WHERE id = $1`, [running.id, `${peer.name} focus ${n}`]);
      const [task, note] = [mine.length ? rng.pick(mine) : null, `${peer.name} focus ${n} running`];
      return one(`focus "${note}" on "${task?.title ?? "no task"}"`, `INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at, note) VALUES ($1, $2, $3, $4, now() - interval '10 minutes', $5)`,
        [uuidFrom(rng), peer.ws, owner, task?.id ?? null, note]);
    }
    case "suggestion": {
      // an item is named by its suggestion's proposal and its place in it (the generator gives each proposal its own name)
      const pending = inSeedOrder((await q<{ id: string; name: string }>(`SELECT i.id::text, s.proposal_hash || '/' || i.seq AS name FROM ai_edit_suggestion_items i JOIN ai_edit_suggestions s ON s.id = i.suggestion_id
        WHERE s.workspace_id = $1 AND i.status = 'pending'`, [peer.ws])).rows, (i) => i.name);
      if (pending.length && rng.chance(0.6)) {
        const [item, status] = [rng.pick(pending), rng.pick(["accepted", "rejected"])];
        return one(`suggestion "${item.name}" ${status}`, `UPDATE ai_edit_suggestion_items SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [item.id, status, owner]);
      }
      const agent = inSeedOrder((await q<{ id: string; name: string }>(`SELECT id::text, name FROM actors WHERE workspace_id = $1 AND type = 'agent'`, [peer.ws])).rows, (x) => x.name)[0];
      if (!agent || !mine.length) return null;
      const [sug, note, proposal] = [uuidFrom(rng), rng.pick(mine), `${peer.name}-${n}`];
      await one(`suggestion "${proposal}"`, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash)
                 SELECT $1, $2, space_id, id, $4, markdown, title, $5 FROM content_nodes WHERE id = $3`, [sug, peer.ws, note.id, agent.id, proposal]);
      return one(`suggestion "${proposal}" on "${note.title}" by "${agent.name}"`, `INSERT INTO ai_edit_suggestion_items (id, suggestion_id, seq, kind, base_text, new_text) VALUES ($1, $3, 0, 'replace', 'a', $4), ($2, $3, 1, 'comment', '', $4)`,
        [uuidFrom(rng), uuidFrom(rng), sug, `${peer.name} ${n}`]);
    }
    case "binding": {
      if (!mine.length) return null;
      const [note, text] = [rng.pick(mine), `words ${rng.int(6)}`];
      // a link text bound again names the new anchor (a person confirmed another paragraph): every pick writes
      return one(`binding "${note.title}" "${text}"`, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, $3, $4)
                         ON CONFLICT (workspace_id, note_id, link_text) DO UPDATE SET anchor_id = EXCLUDED.anchor_id`,
        [peer.ws, note.id, text, `anc-${peer.name}-${n}`]);
    }
    case "operator": {
      // a person or AI operator is written on the main server only (migration 237): the node that never joined makes or renames one; a device changes what an AI
      // operator may do in its space (its membership, a table of its own). Operators are named: the generator gives each its own name
      const joined = (await q(`SELECT 1 FROM sync_join WHERE workspace_id = $1 AND state = 'done'`, [peer.ws])).rows.length > 0;
      const agents = inSeedOrder((await q<{ id: string; name: string }>(`SELECT id::text, name FROM actors WHERE workspace_id = $1 AND type = 'agent'`, [peer.ws])).rows, (x) => x.name);
      const helpers = agents.filter((x) => x.name.startsWith("Helper "));
      if (!joined) {
        if (helpers.length && rng.chance(0.5)) {
          const [x, name, mode] = [rng.pick(helpers), `Helper ${peer.name} ${n}`, rng.pick(["suggest", "apply"])];
          return one(`operator "${x.name}" → "${name}" ${mode}`, `UPDATE actors SET name = $2, write_mode = $3 WHERE id = $1`, [x.id, name, mode]);
        }
        const [id, name] = [uuidFrom(rng), `Helper ${peer.name} ${n}`];
        await one(`operator "${name}" made`, `INSERT INTO actors (id, workspace_id, name, type, write_mode) VALUES ($1, $2, $3, 'agent', 'suggest')`, [id, peer.ws, name]);
        return one(`operator "${name}" made, a member`, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'suggest')`, [peer.space, id]);
      }
      const pool = helpers.length ? helpers : agents;
      if (!pool.length) return null;
      const [x, permission] = [rng.pick(pool), rng.pick(["view", "suggest", "edit"])];
      return one(`operator "${x.name}" ${permission}`, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, $3) ON CONFLICT (space_id, actor_id) DO UPDATE SET permission = EXCLUDED.permission`,
        [peer.space, x.id, permission]);
    }
  }
}

/** Three nodes A, B, C holding one workspace: A is the source world (`markWorld`), B and C joined from A's snapshot, each admits the other two as senders, every module
 *  on. The nodes are pushed onto `open` for the caller to close. `secretNote`: a note of a space the owner is not a member of (what a bundle withholds). */
export async function manyPeers(open: RealNode[], count: number): Promise<Peers> {
  const nodes: RealNode[] = [];
  for (const name of ["a", "b", "c", "d", "e", "f"].slice(0, count)) nodes.push(await openNode(name));
  open.push(...nodes);
  const world = await buildSourceWorld(nodes[0]!);
  const first = peerOf("A", nodes[0]!, world);
  await markWorld(first);
  const cap = await capture(nodes[0]!, world, 12_000);
  for (const node of nodes.slice(1)) await fillFrom(node, world, cap);
  const peers = [first, ...nodes.slice(1).map((node, i) => peerOf("BCDEF"[i]!, node, world))];
  for (const x of peers) for (const y of peers) if (x !== y) await admit(x, y);
  for (const p of peers) await onNode(p.node, () => setModulesOn(p.ws, null));
  const roles = { ws: world.ws, owner: world.owner.id, friend: world.friend.id, spaceA: world.spaceA, spaceB: world.spaceB, secretSpace: world.secretSpace, secretNote: world.secretNote };
  ROLES.set(peers, roles);
  return Object.assign(peers, { secretNote: world.secretNote });
}
const ROLES = new WeakMap<readonly Peer[], Record<string, string>>();
/** The ids `manyPeers` built the world of `peers` with, by role (a trace keeps them: helpers/operationTrace.ts). */
export const rolesOf = (peers: readonly Peer[]): Record<string, string> => ROLES.get(peers)!;

export type Peers = Peer[] & { secretNote?: string };
export const threePeers = (open: RealNode[]): Promise<Peers> => manyPeers(open, 3);

/** A bundle from `from` for `to`: what `to` holds is asked of `to`, the bundle is read on `from`, and goes through JSON as it would on the wire. */
export async function bundleFor(from: Peer, to: Peer, options: { pageBytes?: number; to?: string } = {}): Promise<ChangeBundle> {
  const trace = recording(), n = trace?.nextBundle() ?? 0;
  await trace?.add({ k: "bundle", from: from.name, to: to.name, n, ...options, ...aheadNow() });
  await exchanged(from, to);
  const have = await onNode(to.node, () => readHave(to.ws));
  const pages = await onNode(from.node, () => readChangeBundle(from.owner, from.ws, have, { to: null, realign: [], before: null, ...options }));
  const bundle = bundleOf(JSON.parse(JSON.stringify(pages)));
  trace?.bundle(bundle, n);
  return bundle;
}

/** Everything `from` holds, sent again as if `to` held nothing (`have` empty), through JSON: what a node that exchanged to the end must take without a change or a refusal. */
export async function resendAll(from: Peer, to: Peer) {
  await recording()?.add({ k: "resend", from: from.name, to: to.name, ...aheadNow() });
  await exchanged(from, to);
  return applyAt(to, bundleOf(JSON.parse(JSON.stringify(await onNode(from.node, () => readChangeBundle(from.owner, from.ws, {}, { realign: [], to: null, before: null }))))));
}

/** Take a bundle at `to`. */
export const take = async (to: Peer, bundle: ChangeBundle) => {
  const trace = recording();
  if (trace) await trace.add({ k: "take", to: to.name, n: trace.numberOfBundle(bundle), ...aheadNow() });
  return applyAt(to, bundle);
};
const applyAt = async (to: Peer, bundle: ChangeBundle) => { await exchanged(null, to); markIfOtherProcess("bundle"); return onNode(to.node, () => applyChangeBundle(to.ws, bundle)); };

/** `to` takes everything `from` has that it lacks. */
export async function exchange(from: Peer, to: Peer, options: { pageBytes?: number } = {}) {
  return take(to, await bundleFor(from, to, options));
}

/** Quiet within this many rounds, or a settling fails: a merge that does not settle is a finding of its own. Fewer than that is checked too (`allowedRounds`). */
const SETTLE_ROUNDS = 6;

/** How many rounds a group may take to settle: a write crosses one pair a round, so it reaches every node within the group's widest gap (the longest of the shortest
 *  paths between two of its nodes, over the pairs that exchanged), and one more round stores nothing. Two nodes: 2. Taking a bundle writes nothing of the taker's own
 *  (since generations, migration 262, no holder sends a row again), so nothing starts a second wave. More than that is a merge answering its own merge. */
function allowedRounds<P>(pairs: Pairs<P>): number {
  let widest = 0;
  for (const start of new Set(pairs.flat())) {
    const dist = new Map<P, number>([[start, 0]]);
    for (const queue = [start]; queue.length;) {
      const x = queue.shift()!;
      for (const [from, to] of pairs) if (from === x && !dist.has(to)) { dist.set(to, dist.get(x)! + 1); queue.push(to); }
    }
    widest = Math.max(widest, ...dist.values());
  }
  return widest + 1;
}

/** Both directions of a pair, `a` sending first. */
export const bothWays = <P>(a: P, b: P): readonly (readonly [P, P])[] => [[a, b], [b, a]];
/** Every direction of every pair, in the order the peers are listed. */
export const everyPair = <P>(peers: readonly P[]): Pairs<P> => peers.flatMap((x) => peers.filter((y) => y !== x).map((y) => [x, y] as const));
type Pairs<P> = readonly (readonly [P, P])[];
type Send<P> = (from: P, to: P) => Promise<Parameters<typeof movedBy>[0]>;
type SettleOptions<P> = { send?: Send<P>; judge?: (excess: string) => void };

/**
 * The one place that decides how far a group exchanges before it is compared: over `pairs`, in their order, round after round until a round stores nothing (that
 * round counted). A re-send (the report's `resent`: a note a node held alive was made again over a delete it had not seen, README of stampedMerge 「筆記以同一個
 * id 重建時」) is a write made while taking a bundle, so it reaches the node it came from only in a later round; a fixed number of rounds misses one written in
 * the last. No test writes its own number of rounds (test/guards/settleRounds.guard.test.ts). More than SETTLE_ROUNDS rounds still storing throws.
 *
 * `send` is the exchange of one pair (default `exchange`): a test whose nodes live in another process, keeps a model in step or records refusals hands its own.
 * `judge` is told when settling took more rounds than these pairs call for (`allowedRounds`); it throws by default. Returns the rounds.
 *
 *   await settleOver([[b, a], [c, a], [a, b], [a, c]]); // a star around A
 */
export function settleOver(pairs: Pairs<Peer>, options?: SettleOptions<Peer>): Promise<{ rounds: number }>;
export function settleOver<P>(pairs: Pairs<P>, options: SettleOptions<P> & { send: Send<P> }): Promise<{ rounds: number }>;
export async function settleOver(pairs: Pairs<Peer>, options: SettleOptions<Peer> = {}): Promise<{ rounds: number }> {
  const { send = exchange, judge = (excess: string) => { throw new Error(excess); } } = options;
  let rounds = 0;
  for (let stored = 1; stored > 0; rounds++) {
    if (rounds >= SETTLE_ROUNDS) throw new Error(`still storing after ${SETTLE_ROUNDS} rounds`);
    stored = 0;
    for (const [x, y] of pairs) stored += movedBy(await send(x, y));
  }
  const nodes = new Set(pairs.flat()).size, allowed = allowedRounds(pairs);
  if (rounds > allowed) judge(`needed ${rounds} exchange rounds to settle, more than the ${allowed} a group of ${nodes} nodes needs to deliver what was written (one pair a round, then a round that stores nothing)`);
  return { rounds };
}

/** Both ways between two nodes, until a round stores nothing. */
export const settleBoth = (a: Peer, b: Peer) => settleOver(bothWays(a, b));

/** An exchange in which nothing is refused (`settleOver`'s `send` for a test that says so). */
export async function takenWhole(from: Peer, to: Peer) {
  const report = await exchange(from, to);
  if (report.rejected.length) throw new Error(`${from.name} → ${to.name} refused: ${JSON.stringify(report.rejected)}`);
  return report;
}


export const nodeIdOf = (p: Peer): Promise<string> => onNode(p.node, () => localNodeId());
export const admit = (centre: Peer, other: Peer): Promise<void> => nodeIdOf(other).then((id) => onNode(centre.node, () => admitSyncNode(centre.ws, id)));

/** What a peer holds of the workspace, in the terms two databases can be compared in: the digest (rows and stamps with saw and meta and the other heads), and the stamps and heads as they are. */
/** `derived`: the columns derived on each node, compared as it says — the one list (spine/snapshotTables.ts DERIVED_PER_NODE_COLUMNS) unless a test hands another (a negative control). */
export async function peerStateOf(p: Peer, derived: DerivedColumns = DERIVED_PER_NODE_COLUMNS): Promise<{ digest: TableDigest[]; stamps: unknown; heads: unknown; conflicts: string[] }> {
  const digest = await replicatedDigestAs(p.node, p.ws, p.owner, derived);
  const carried = new Set<string>(CARRIED_LABELS);
  const stamps = (await stampsOfWorkspace(p.node, p, await outOfScopeIds(p.node, p))).filter((s) => carried.has(String(s.table_name))).map((s) => ({ ...s }));
  const heads = (await headsOfWorkspace(p.node, p)).filter((h) => carried.has(String(h.table_name)));
  const conflicts = heads.map((h) => `${String(h.row_key)}/${String(h.field)}/${String(h.origin)}:${String(h.seq)}/${String(h.value)}`).sort();
  return { digest, stamps, heads, conflicts };
}

/**
 * XS11 "the product tables hold no skeleton" (permanent-delete redesign §2.7 guard 2, §6.1): no row of a table whose rows are their own is in its table while its
 * life (its `*`: SQL sync_row_life) is even, i.e. deleted for good. The local clean-up (W9) removes the product row on every node that takes the delete. A row of a
 * table that hangs on notes has no life of its own (the owner's Q10): its note's foreign key removes it. Returns the rows that break it (table/key).
 */
export async function skeletonsInProductTables(p: Peer): Promise<string[]> {
  const out: string[] = [];
  for (const src of UNIT_SOURCES.filter((s) => s.rows && !s.hangsOn)) {
    const id = rowMatchOf(src, []).idSql("t");
    const where = src.workspace && "column" in src.workspace ? `t.${quote(src.workspace.column)} = $1` : "$1::uuid IS NOT NULL";
    const rows = await onNode(p.node, async () => (await q<{ k: string }>(
      `SELECT ${id} AS k FROM ${quote(src.table)} t WHERE ${where} AND sync_row_life($1::uuid, $2, ${id}) % 2 = 0 AND sync_row_life($1::uuid, $2, ${id}) > 0`, [p.ws, src.label])).rows);
    out.push(...rows.map((r) => `${src.label}/${r.k}`));
  }
  return out;
}

/** The other way round, for a shortcut at the top: one whose `*` says it is there, to a note never deleted for good, is in its table. Nodes that all lack it hold
 *  the same data, so comparing two of them does not see it. Returns the ids that break it. */
export async function topShortcutsWithoutARow(p: Peer): Promise<string[]> {
  return onNode(p.node, async () => (await q<{ k: string }>(
    `SELECT s.row_key AS k FROM sync_stamps s WHERE s.workspace_id = $1 AND s.table_name = 'note_pointers' AND s.field = '*' AND NOT s.deleted
       AND s.meta -> 'on' ->> 0 IS NULL AND sync_row_life($1::uuid, 'content_nodes', s.meta -> 'on' ->> 1) = 1
       AND EXISTS (SELECT 1 FROM content_nodes c WHERE c.workspace_id = $1 AND c.id::text = s.meta -> 'on' ->> 1)
       AND NOT EXISTS (SELECT 1 FROM note_pointers n WHERE n.id::text = s.row_key)`, [p.ws])).rows.map((r) => r.k));
}

/**
 * The same pair pinned again after a removal, which random writes all but never draw: two of the peers remove one shortcut without seeing each other's removal, then
 * one of the two pins it again. `rng` picks who and in which order; `atTop` whether it has no parent. All peers hold the shortcut first and take everything after
 * (through `peers[0]`). Returns the pointer's id.
 */
export async function pinAgainAfterTwoRemovals(peers: readonly Peer[], rng: Rng, atTop: boolean): Promise<string> {
  const [hub, ...others] = peers as [Peer, ...Peer[]];
  const spread = async () => { for (const p of others) await exchange(p, hub); for (const p of others) await exchange(hub, p); };
  const note = async () => { const id = uuidFrom(rng); await onNode(hub.node, () => hub.call("POST", "/api/nodes", { id, title: `pinned ${id}`, markdown: "x", space_id: hub.space })); return id; };
  const pin = { target_id: await note(), parent_id: atTop ? null : await note() };
  const pinOn = async (p: Peer, label: string) => String((await onNode(p.node, () => p.call("POST", "/api/pointers", { ...pin, display_prefix: label }))).id);
  const id = await pinOn(hub, "first");
  await spread();
  const first = rng.pick([...peers]), second = rng.pick(peers.filter((p) => p !== first));
  for (const p of [first, second]) await onNode(p.node, () => p.call("DELETE", `/api/pointers/${id}`));
  await pinOn(rng.pick([first, second]), "again");
  await spread();
  await spread();
  return id;
}

/** Two peers hold the same replicated data: rows (the columns derived on each node compared as `derived` says), stamps and other heads (with every column the
 *  unit store writes: canonicalStore.ts expectSameStoredForm); and neither holds a row of a dead generation in its product tables (XS11, `skeletonsInProductTables`). */
export async function expectSame(a: Peer, b: Peer, label = "", derived: DerivedColumns = DERIVED_PER_NODE_COLUMNS): Promise<{ a: Awaited<ReturnType<typeof peerStateOf>>; b: Awaited<ReturnType<typeof peerStateOf>> }> {
  const [sa, sb] = [await peerStateOf(a, derived), await peerStateOf(b, derived)];
  const diff = compareDigests(sa.digest, sb.digest);
  if (diff.length) {
    // name what differs: the rows (columns) and the stamps of the tables that differ, a few of each
    const detail: Record<string, unknown> = {};
    for (const t of [...new Set(diff.map((d) => d.table))]) {
      // each row as the digest compared it: a derived column taken off, and put back as compared (comparedSql: only whether it is set) where it is
      const how = derived[t] ?? {};
      const putBack = Object.entries(how).map(([c, h]) => [c, comparedSql(h, `t."${c}"`)] as const).filter(([, v]) => v !== null).map(([c, v]) => ` || jsonb_build_object('${c}', ${v})`).join("");
      const rowsOf = (p: Peer) => onNode(p.node, async () => (await q<{ r: unknown }>(`SELECT (to_jsonb(t) - $2::text[])${putBack} AS r FROM "${t}" t ${t === "content_nodes" || t === "node_attributes" || t === "note_pointers" ? "WHERE t.workspace_id = $1" : "WHERE $1::uuid IS NOT NULL"}`, [p.ws, Object.keys(how)])).rows.map((x) => JSON.stringify(x.r)));
      const stampsOf = (p: Peer) => onNode(p.node, async () => (await q<{ r: unknown }>(`SELECT to_jsonb(s) AS r FROM sync_stamps s WHERE workspace_id = $1 AND split_part(table_name, '.', 1) = $2`, [p.ws, t])).rows.map((x) => JSON.stringify(x.r)));
      const [ra, rb, sa2, sb2] = [await rowsOf(a), await rowsOf(b), await stampsOf(a), await stampsOf(b)];
      const only = (x: string[], y: string[]) => { const ys = new Set(y); return x.filter((v) => !ys.has(v)).slice(0, 2); };
      detail[t] = { rowsOnlyA: only(ra, rb), rowsOnlyB: only(rb, ra), stampsOnlyA: only(sa2, sb2), stampsOnlyB: only(sb2, sa2) };
    }
    throw new Error(`${label} ${a.name} and ${b.name} differ: ${JSON.stringify(diff)} ${JSON.stringify(detail)}`);
  }
  const firstDiff = (x: unknown[], y: unknown[]) => { const xs = new Set(x.map((v) => JSON.stringify(v))), ys = new Set(y.map((v) => JSON.stringify(v))); return { only: [...xs].filter((v) => !ys.has(v)).slice(0, 3), other: [...ys].filter((v) => !xs.has(v)).slice(0, 3) }; };
  if (JSON.stringify(sa.stamps) !== JSON.stringify(sb.stamps)) throw new Error(`${label} ${a.name} and ${b.name} hold different stamps: ${JSON.stringify(firstDiff(sa.stamps as unknown[], sb.stamps as unknown[]))}`);
  if (JSON.stringify(sa.heads) !== JSON.stringify(sb.heads)) throw new Error(`${label} ${a.name} and ${b.name} hold different other heads: ${JSON.stringify(firstDiff(sa.heads as unknown[], sb.heads as unknown[]))}`);
  for (const p of [a, b]) { const s = await skeletonsInProductTables(p); if (s.length) throw new Error(`${label} ${p.name} holds rows deleted for good in its product tables (XS11): ${JSON.stringify(s.slice(0, 5))}`); }
  for (const p of [a, b]) { const s = await topShortcutsWithoutARow(p); if (s.length) throw new Error(`${label} ${p.name} holds live shortcuts at the top with no row: ${JSON.stringify(s.slice(0, 5))}`); }
  // and every column the unit store writes (kept values, `valueless`, `parts`, generations): the same state is the same stored form (canonicalStore.ts, #2767)
  await expectSameStoredForm(a, b, label);
  return { a: sa, b: sb };
}

/** `have` with `origin` at `n` in every carried label: a test's "the receiver holds n of this origin", in the per-label form (spine/stampedBundle.ts Have). */
export const withOriginAt = (have: Have, origin: string, n: number): Record<string, Record<string, number>> =>
  Object.fromEntries(CARRIED_LABELS.map((l) => [l, { ...(have[l] ?? {}), [origin]: n }]));

/** The number a Have gives `origin`, the same in every carried label (what a node holds after taking whole bundles; a test that reads one number per origin).
 *  Undefined when no label names it; throws when the labels differ (the test then has to say which label it means). */
export function heldAt(have: Have, origin: string): number | undefined {
  const per = CARRIED_LABELS.map((l) => (have[l] && Object.hasOwn(have[l]!, origin) ? have[l]![origin]! : undefined));
  if (per.every((n) => n === undefined)) return undefined;
  if (new Set(per).size !== 1) throw new Error(`the labels hold ${origin} to different numbers: ${JSON.stringify(per)}`);
  return per[0]!;
}

/** The least number a Have gives `origin` over every carried label (a label that does not name it: 0): how far it holds that origin's writes to every table. */
export const leastAt = (have: Have, origin: string): number => Math.min(...CARRIED_LABELS.map((l) => (have[l] && Object.hasOwn(have[l]!, origin) ? have[l]![origin]! : 0)));

export { makeRng };

/** What taking a bundle changed, for "did this round store anything": the units it stored, the versions, positions and edits it wrote or put to wait (history batch 4; the edits: Eg-walker step 1 batch 3), and
 *  the origins whose history number moved. A history number can move one hop after the versions it covers arrived (a node relays the number once it holds it), with
 *  no unit and no version stored: a round that moved one is no quiet round. */
export function movedBy(report: { stored?: number; history?: { versions: number; positions: number; edits?: number; waiting: number }; advanced?: Record<string, Record<string, number>> } | undefined): number {
  if (!report) return 0;
  const h = report.history;
  return (report.stored ?? 0) + (h ? h.versions + h.positions + (h.edits ?? 0) + h.waiting : 0) + Object.keys(report.advanced?.[HISTORY_LABEL] ?? {}).length;
}
