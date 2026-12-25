// A row the reader's scope leaves out is withheld from a change bundle while it is there (I5, spine/stampedBundle.ts); once it is deleted, only its tombstone is left, and
// that tombstone must be withheld the same way while what the row hangs on (a note, a space, a person: its KEY names it) is still held and still out of the reader's scope.
// Otherwise the receiver holds the delete of a row it never had, the sender leaves it out of what the owner holds, and the two differ for ever (a card taken off a note of a
// space the owner is not in: seedReplay, PROPS_SEED=299448585). One rule for every table whose `where` judges a row through a key column (snapshotTables.ts goneOutOfScopeSql):
// each kind of reference is written here through a real delete — a note (node_positions; node_attributes, whose key is its note and name, not its id), a space
// (space_members), a person (actor_prefs) — and the row that hangs on something the owner reads is still sent. The ending of every bundle test (helpers/stampedEnding.ts) then checks both nodes hold the same.
// A snapshot follows the same rule (snapshotTables.ts goneOutOfScopeSql): a node that joins after those deletes is given none of them either, nor is it counted in
// the snapshot's digest. Before, the snapshot carried every tombstone, so a node that joined after the owner was out of a space held deletes no bundle would bring it,
// and the node it joined from left them out of what the owner holds (the write-route sweep's rescue world: a member taken out of a space the owner is not in). The
// negative control turns the rule off for the snapshot only (a test double of goneOutOfScopeSql while the snapshot is read): the ending is red again.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { goneOutOfScopeSql, wholeWorkspace, type Scope } from "../spine/snapshotTables.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { admit, bundleFor, nodeIdOf, peerOf, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { endExchange, endedByTheTest } from "./helpers/stampedEnding.js";

/** The negative control's switch: while on, the rule leaves nothing out (what the snapshot did before it followed the rule). */
const rule = vi.hoisted(() => ({ off: false }));
vi.mock("../spine/snapshotTables.js", async (original) => {
  const real = await original<typeof import("../spine/snapshotTables.js")>();
  return { ...real, goneOutOfScopeSql: (...args: Parameters<typeof real.goneOutOfScopeSql>) => (rule.off ? "false" : real.goneOutOfScopeSql(...args)) };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

/** The delete stamp (`*`, deleted) of a row on `p`, by its label and key. */
const tombstoneSeq = (p: Peer, label: string, rowKey: string) => onNode(p.node, async () => {
  const r = await q<{ seq: string }>(`SELECT seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*' AND deleted`, [p.ws, label, rowKey]);
  return r.rows[0] ? Number(r.rows[0].seq) : null;
});

/** A reader who may read nothing: every row a key names that this node holds is out of its scope. */
const readsNothing: Scope = { nodeRow: () => "false", node: () => "false", space: () => "false", person: () => "false" };
/** Whether, on `p`, the rule leaves out a gone row of `label` whose key is `key` for a reader of `scope` (the rule run on the node's database, as its callers run it). */
const leftOut = (p: Peer, label: string, key: string, scope: Scope) => onNode(p.node, async () =>
  (await q<{ out: boolean }>(`SELECT ${goneOutOfScopeSql(label, "g.key", scope)} AS out FROM (SELECT $1::uuid AS ws, $2::text AS key) g`, [p.ws, key])).rows[0]!.out);

/** On A: a card put down and taken off, and a value set and removed, on the friend's note and on a note the owner reads; the friend taken out of the space only they
 *  are in; their preference deleted. `out`: the deletes the owner may not read; `seen`: the ones on the note the owner reads. */
async function deletesOnA(a: Peer, world: SourceWorld): Promise<{ out: { label: string; key: string }[]; seen: { label: string; key: string }[] }> {
  const shown = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND node_type = 'content' AND deleted_at IS NULL ORDER BY title LIMIT 1`, [a.ws, world.spaceA])).rows[0]!.id);
  await onNode(a.node, async () => {
    for (const node of [world.secretNote, shown]) {
      await writeAsOwner(a, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 1, 2, $2)`, [node, a.ws]);
      await writeAsOwner(a, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [node]);
      await writeAsOwner(a, `INSERT INTO node_attributes (workspace_id, node_id, key, value, source) VALUES ($1, $2, 'scale-value', 'v', 'ui')`, [a.ws, node]);
      await writeAsOwner(a, `DELETE FROM node_attributes WHERE node_id = $1 AND key = 'scale-value'`, [node]);
      // a shortcut's key is its own id: which note it pointed at is only in what the node keeps of it (note_pointer_ends)
      await writeAsOwner(a, `INSERT INTO note_pointers (id, workspace_id, parent_id, target_id, order_key) VALUES (gen_random_uuid(), $1, NULL, $2, 'a0')`, [a.ws, node]);
      await writeAsOwner(a, `DELETE FROM note_pointers WHERE workspace_id = $1 AND target_id = $2 AND parent_id IS NULL`, [a.ws, node]);
    }
    await writeAsOwner(a, `DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [world.secretSpace, world.friend.id]);
    await writeAsOwner(a, `DELETE FROM actor_prefs WHERE actor_id = $1 AND key = 'theme'`, [world.friend.id]);
  });
  const pointerTo = (target: string) => onNode(a.node, async () => (await q<{ id: string }>(`SELECT derive_row_id('note_pointer', '', $1)::text AS id`, [target])).rows[0]!.id);
  const out = [
    { label: "note_pointers", key: await pointerTo(world.secretNote) },
    { label: "node_positions", key: `${world.secretNote}/scale-board` },
    { label: "node_attributes", key: `${world.secretNote}/scale-value` },
    { label: "space_members", key: `${world.secretSpace}/${world.friend.id}` },
    { label: "actor_prefs", key: `${world.friend.id}/theme` },
  ];
  const seen = [{ label: "note_pointers", key: await pointerTo(shown) }, { label: "node_positions", key: `${shown}/scale-board` }, { label: "node_attributes", key: `${shown}/scale-value` }];
  for (const t of [...out, ...seen]) expect(await tombstoneSeq(a, t.label, t.key), `A deleted ${t.label} ${t.key}`).not.toBeNull();
  return { out, seen };
}

/** Two nodes; the deletes on A (`deletesOnA`) made before B joins from A's snapshot. `snapshotWithoutRule`: the snapshot is read with the rule off (the control). */
async function joinedAfterDeletes(opened: RealNode[], snapshotWithoutRule: boolean) {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  opened.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const deletes = await deletesOnA(a, world);
  rule.off = snapshotWithoutRule;
  let cap: Awaited<ReturnType<typeof capture>>;
  try { cap = await capture(na, world, 12_000); } finally { rule.off = false; }
  const carried = new Set(cap.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "row" ? i.stamps.map((s) => `${s.label} ${s.rowKey}`) : i.kind === "life" ? [`${i.stamp.label} ${i.stamp.rowKey}`] : []))));
  // the join checks the digest: the source counted what it sent
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  await admit(b, a);
  return { a, b, carried, ...deletes };
}

describe.skipIf(!isTestDb)("a deleted row whose key names what the reader may not read is withheld like the row was", () => {
  it("every kind of key reference a table's scope uses is one some table has (a new kind needs a case here); a row's key is read as its label says", async () => {
    const opened: RealNode[] = [await openNode("a")];
    try {
      const world = await buildSourceWorld(opened[0]!);
      const a = peerOf("A", opened[0]!, world);
      // a key whose every part names one held row of a kind: the rule judges the label by that kind when a reader who may read nothing leaves it out
      const named = { node: world.secretNote, space: world.secretSpace, person: world.friend.id } as const;
      const kindsOf = async (label: string, parts: number) => {
        const kinds: string[] = [];
        for (const [kind, id] of Object.entries(named)) if (await leftOut(a, label, Array(parts).fill(id).join("/"), readsNothing)) kinds.push(kind);
        return kinds;
      };
      const kinds = new Set<string>();
      for (const s of UNIT_SOURCES) for (const k of await kindsOf(s.label, s.key.length)) kinds.add(k);
      expect([...kinds].sort()).toEqual(["node", "person", "space"]);
      // tables whose primary key is not their row key: a value (key "<note>/<name>", its id is not in it), a link (three parts), a link binding (no workspace in it)
      expect(await kindsOf("node_positions", 2)).toEqual(["node"]);
      expect(await kindsOf("node_attributes", 2)).toEqual(["node"]);
      expect(await kindsOf("node_edges", 3)).toEqual(["node"]);
      expect(await kindsOf("block_link_bindings", 2)).toEqual(["node"]);
      expect(await leftOut(a, "node_attributes", `${world.secretNote}/a name/with a slash`, readsNothing), "a name that holds a slash is the last part").toBe(true);
      // a reader of the whole workspace is never left out of anything; a key that names nothing held any more is not left out
      expect(await leftOut(a, "node_attributes", `${world.secretNote}/x`, wholeWorkspace()), "the whole workspace reads it").toBe(false);
      expect(await leftOut(a, "node_attributes", `00000000-0000-0000-0000-000000000000/x`, readsNothing), "a note not held").toBe(false);
    } finally { for (const n of opened) await n.close().catch(() => undefined); }
  }, 300_000);

  it("a card and a value taken off a note of a space the owner is not in, a member taken out of that space, the friend's preference deleted: none reaches B; the ones the owner sees do", async () => {
    const [na, nb] = [await openNode("a"), await openNode("b")];
    const opened: RealNode[] = [na, nb];
    try {
      const world = await buildSourceWorld(na);
      const a = peerOf("A", na, world);
      const cap = await capture(na, world, 12_000);
      await fillFrom(nb, world, cap);
      const b = peerOf("B", nb, world);
      await admit(a, b);
      await admit(b, a);
      const { out, seen } = await deletesOnA(a, world);

      const bundle = await bundleFor(a, b);
      const carried = new Set(bundle.items.flatMap((i) => (i.kind === "row" ? i.stamps.map((s) => `${s.label} ${s.rowKey}`) : [`${i.stamp.label} ${i.stamp.rowKey}`])));
      expect(out.filter((t) => carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "deletes of rows the owner may not read are not in the owner's bundle").toEqual([]);
      expect(seen.filter((t) => !carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "the deletes on the note the owner sees are sent").toEqual([]);
      const aOrigin = await nodeIdOf(a);
      for (const t of out) {
        const seq = (await tombstoneSeq(a, t.label, t.key))!;
        expect(bundle.upTo[t.label]?.[aOrigin] ?? 0, `B will hold A's ${t.label} writes only up to before the withheld delete`).toBeLessThan(seq);
      }
      await take(b, bundle);
      for (const t of out) expect(await tombstoneSeq(b, t.label, t.key), `B holds no delete of ${t.label} ${t.key}`).toBeNull();
      for (const t of seen) expect(await tombstoneSeq(b, t.label, t.key), `B holds the delete of ${t.label} ${t.key}`).not.toBeNull();
      expect((await take(b, await bundleFor(a, b))).stored, "the next bundle stores nothing").toBe(0);
    } finally { for (const n of opened) await n.close().catch(() => undefined); }
  }, 300_000);

  it("the same deletes made before a node joins: its snapshot carries none of them, carries the ones the owner sees, and the ending finds nothing", async () => {
    const opened: RealNode[] = [];
    try {
      const { a, b, carried, out, seen } = await joinedAfterDeletes(opened, false);
      expect(out.filter((t) => carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "deletes of rows the owner may not read are not in the owner's snapshot").toEqual([]);
      expect(seen.filter((t) => !carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "the deletes on the note the owner sees are in it").toEqual([]);
      for (const t of out) expect(await tombstoneSeq(b, t.label, t.key), `B holds no delete of ${t.label} ${t.key}`).toBeNull();
      for (const t of seen) expect(await tombstoneSeq(b, t.label, t.key), `B holds the delete of ${t.label} ${t.key}`).not.toBeNull();
      await endExchange([a, b]);
      endedByTheTest();
    } finally { for (const n of opened) await n.close().catch(() => undefined); }
  }, 600_000);

  it("negative control: the snapshot read with the rule off carries those deletes, B holds them, and the ending is red as the write-route sweep was", async () => {
    const opened: RealNode[] = [];
    try {
      const { a, b, carried, out } = await joinedAfterDeletes(opened, true);
      expect(out.filter((t) => carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "without the rule the snapshot carries them").toEqual(out.map((t) => t.label));
      for (const t of out) expect(await tombstoneSeq(b, t.label, t.key), `B holds the delete of ${t.label} ${t.key}`).not.toBeNull();
      await expect(endExchange([a, b])).rejects.toThrow(/hold different stamps/);
      endedByTheTest();
    } finally { for (const n of opened) await n.close().catch(() => undefined); }
  }, 600_000);
});
