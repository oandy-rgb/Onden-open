// A row the reader's scope leaves out is withheld from a change bundle while it is there (I5, spine/stampedBundle.ts); once it is deleted, only its tombstone is left, and
// that tombstone must be withheld the same way while what the row hangs on (a note, a space, a person: its KEY names it) is still held and still out of the reader's scope.
// Otherwise the receiver holds the delete of a row it never had, the sender leaves it out of what the owner holds, and the two differ for ever (a card taken off a note of a
// space the owner is not in: seedReplay, PROPS_SEED=299448585). One rule for every table whose `where` judges a row through a key column (snapshotTables.ts keyScopeRefs):
// each kind of reference is written here through a real delete — a note (node_positions), a space (space_members), a person (actor_prefs) — and the row that hangs on
// something the owner reads is still sent. The ending of every bundle test (helpers/stampedEnding.ts) then checks both nodes hold the same.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { keyScopeRefs } from "../spine/snapshotTables.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, nodeIdOf, peerOf, take, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

/** The delete stamp (`*`, deleted) of a row on `p`, by its label and key. */
const tombstoneSeq = (p: Peer, label: string, rowKey: string) => onNode(p.node, async () => {
  const r = await q<{ seq: string }>(`SELECT seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*' AND deleted`, [p.ws, label, rowKey]);
  return r.rows[0] ? Number(r.rows[0].seq) : null;
});

describe.skipIf(!isTestDb)("a deleted row whose key names what the reader may not read is withheld like the row was", () => {
  it("every kind of key reference a table's scope uses is one some table has (a new kind needs a case here)", () => {
    const kinds = new Set(UNIT_SOURCES.flatMap((s) => keyScopeRefs(s.table, s.key.map((k) => k.column)).map((r) => r.kind)));
    expect([...kinds].sort()).toEqual(["node", "person", "space"]);
    expect(keyScopeRefs("node_positions", ["node_id", "surface"])).toEqual([{ kind: "node", column: "node_id" }]);
  });

  it("a card taken off a note of a space the owner is not in, a member taken out of that space, the friend's preference deleted: none reaches B; a card the owner sees does", async () => {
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
      const seen = world.spaceA;
      const shown = await onNode(na, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND node_type = 'content' AND deleted_at IS NULL ORDER BY title LIMIT 1`, [a.ws, seen])).rows[0]!.id);
      // on A: put down and take off a card on the friend's note and on a note the owner reads; take the friend out of the space only they are in; delete their preference
      await onNode(na, async () => {
        for (const node of [world.secretNote, shown]) {
          await writeAsOwner(a, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 1, 2, $2)`, [node, a.ws]);
          await writeAsOwner(a, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [node]);
        }
        await writeAsOwner(a, `DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [world.secretSpace, world.friend.id]);
        await writeAsOwner(a, `DELETE FROM actor_prefs WHERE actor_id = $1 AND key = 'theme'`, [world.friend.id]);
      });
      const out = [
        { label: "node_positions", key: `${world.secretNote}/scale-board` },
        { label: "space_members", key: `${world.secretSpace}/${world.friend.id}` },
        { label: "actor_prefs", key: `${world.friend.id}/theme` },
      ];
      const inScope = { label: "node_positions", key: `${shown}/scale-board` };
      for (const t of [...out, inScope]) expect(await tombstoneSeq(a, t.label, t.key), `A deleted ${t.label} ${t.key}`).not.toBeNull();

      const bundle = await bundleFor(a, b);
      const carried = new Set(bundle.items.flatMap((i) => (i.kind === "row" ? i.stamps.map((s) => `${s.label} ${s.rowKey}`) : [`${i.stamp.label} ${i.stamp.rowKey}`])));
      expect(out.filter((t) => carried.has(`${t.label} ${t.key}`)).map((t) => t.label), "deletes of rows the owner may not read are not in the owner's bundle").toEqual([]);
      expect(carried.has(`${inScope.label} ${inScope.key}`), "the delete of a card the owner sees is sent").toBe(true);
      const aOrigin = await nodeIdOf(a);
      for (const t of out) {
        const seq = (await tombstoneSeq(a, t.label, t.key))!;
        expect(bundle.upTo[t.label]?.[aOrigin] ?? 0, `B will hold A's ${t.label} writes only up to before the withheld delete`).toBeLessThan(seq);
      }
      await take(b, bundle);
      for (const t of out) expect(await tombstoneSeq(b, t.label, t.key), `B holds no delete of ${t.label} ${t.key}`).toBeNull();
      expect(await tombstoneSeq(b, inScope.label, inScope.key), "B holds the delete of the card the owner sees").not.toBeNull();
      expect((await take(b, await bundleFor(a, b))).stored, "the next bundle stores nothing").toBe(0);
    } finally { for (const n of opened) await n.close().catch(() => undefined); }
  }, 300_000);
});
