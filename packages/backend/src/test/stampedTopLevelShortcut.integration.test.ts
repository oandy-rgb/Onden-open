// Issue #2615: a shortcut at the top (note_pointers with no parent) never left the node that made it: the scope condition asked for its parent note, and no
// note has the id NULL. A shortcut travels by the rule the app reads it by (services/sync/rows.ts readablePointer): its target readable, and its parent readable
// when it has one. So one whose target the receiving operator cannot read is still not sent.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { bundleFor, exchange, resendAll, take, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { snapshotSpec } from "../spine/snapshotTables.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const shortcutsOn = (p: Peer, ids: string[]) => onNode(p.node, async () => (await q<{ id: string; prefix: string | null; parent_id: string | null; target_id: string }>(
  `SELECT id::text, display_prefix AS prefix, parent_id::text, target_id::text FROM note_pointers WHERE workspace_id = $1 AND id = ANY($2::uuid[]) ORDER BY 1`, [p.ws, ids])).rows);
const stampsOn = (p: Peer, id: string) => onNode(p.node, async () => (await q(
  `SELECT field, origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2
   UNION ALL SELECT field, origin, seq::text FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 ORDER BY 1, 2, 3`, [p.ws, id])).rows);

/** The exchanges `run` makes are those of a build before data shape 42: its scope leaves a shortcut at the top out, and no row travels on every bundle. */
async function asBefore42(run: () => Promise<void>) {
  const spec = snapshotSpec("note_pointers")!, { where, everyBundle } = spec;
  spec.where = (s) => `t.workspace_id = $1 AND ${s.node("t.parent_id")} AND ${s.node("t.target_id")}`;
  delete spec.everyBundle;
  try { await run(); } finally { Object.assign(spec, { where, everyBundle }); }
}

const makeNote = async (p: Peer, space = p.space) => {
  const id = randomUUID();
  await onNode(p.node, () => p.call("POST", "/api/nodes", { id, title: `N ${id}`, markdown: "x", space_id: space }));
  return id;
};
const pointAtTop = async (p: Peer, target: string, label: string) =>
  String((await onNode(p.node, () => p.call("POST", "/api/pointers", { target_id: target, parent_id: null, display_prefix: label }))).id);

describe.skipIf(!isTestDb)("a shortcut at the top travels to the nodes whose operator reads its target", () => {
  it("made on A, it is on B and C (B relays it); its removal on C reaches all three; a full resend stores nothing. One to a note the operator cannot read stays on A", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const note = randomUUID();
    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: note, title: "N", markdown: "x", space_id: a.space }));
    const id = String((await onNode(a.node, () => a.call("POST", "/api/pointers", { target_id: note, parent_id: null, display_prefix: "top" }))).id);
    // negative control: a top-level shortcut to the note of a space only the friend is in (the owner's own call would be refused: it cannot read it)
    await onNode(a.node, () => writeAsOwner(a, `INSERT INTO note_pointers (id, workspace_id, parent_id, target_id, order_key, display_prefix) VALUES ($1, $2, NULL, $3, 'a0', 'secret label')`, [randomUUID(), a.ws, peers.secretNote]));
    // the database derives a pointer's id from its two notes, so the hidden one is looked up by its target
    const hiddenId = (await onNode(a.node, async () => (await q<{ id: string }>(
      `SELECT id::text FROM note_pointers WHERE workspace_id = $1 AND target_id = $2 AND parent_id IS NULL`, [a.ws, peers.secretNote])).rows[0]!.id));
    const ids = [id, hiddenId];
    const written = await shortcutsOn(a, ids);
    expect(written.map((r) => r.parent_id), "control: both are at the top, on A").toEqual([null, null]);
    const seen = written.filter((r) => r.id === id);

    await exchange(a, b);
    await exchange(b, c);
    for (const p of [b, c]) {
      expect(await shortcutsOn(p, ids), p.name).toEqual(seen);
      expect(await stampsOn(p, hiddenId), `${p.name}: nothing of the hidden shortcut`).toEqual([]);
    }
    await exchange(a, c); // and straight from the node that holds the hidden one
    expect(await stampsOn(c, hiddenId), "C, from A itself").toEqual([]);

    await onNode(c.node, () => c.call("DELETE", `/api/pointers/${id}`));
    for (let r = 0; r < 3; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    for (const p of [a, b, c]) expect((await shortcutsOn(p, [id])), `${p.name}: removed`).toEqual([]);
    expect(await stampsOn(b, id)).toEqual(await stampsOn(a, id));
    expect(await stampsOn(c, id)).toEqual(await stampsOn(a, id));
    await assertCanonicalStores(peers, { label: "top-level shortcut" });
    for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);

  it("missed while the other side was old, then both updated: the first exchange brings it, in both directions and through a relay; again stores nothing", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const [na, nb] = [await makeNote(a), await makeNote(b)];
    const fromA = await pointAtTop(a, na, "from A"), fromB = await pointAtTop(b, nb, "from B");
    const ids = [fromA, fromB];
    await asBefore42(async () => {
      for (let r = 0; r < 2; r++) for (const [x, y] of [[a, b], [b, a], [b, c], [c, b]] as const) await exchange(x, y);
      expect((await shortcutsOn(a, ids)).map((s) => s.id), "control: missed").toEqual([fromA]);
      expect((await shortcutsOn(b, ids)).map((s) => s.id), "control: missed").toEqual([fromB]);
      expect(await shortcutsOn(c, ids), "control: missed").toEqual([]);
    });
    const both = [...(await shortcutsOn(a, ids)), ...(await shortcutsOn(b, ids))].sort((x, y) => (x.id < y.id ? -1 : 1));

    await exchange(a, b);
    await exchange(b, a);
    expect(await shortcutsOn(a, ids), "A").toEqual(both);
    expect(await shortcutsOn(b, ids), "B").toEqual(both);
    await exchange(b, c); // B has caught up: C's first exchange with it brings both
    expect(await shortcutsOn(c, ids), "C").toEqual(both);
    await exchange(c, b);
    for (const [x, y] of [[a, b], [b, a], [b, c], [c, b]] as const) {
      const again = await exchange(x, y);
      expect({ stored: again.stored, created: again.created, removed: again.removed }, `${x.name} to ${y.name}, again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
    await assertCanonicalStores([a, b, c], { label: "caught up" });
  }, 600_000);

  it("its target out of the operator's reach (access taken away; moved to another space) sends nothing new of it, and it arrives when the reach is back", async () => {
    const peers = await threePeers(open);
    const [a, b] = peers as unknown as [Peer, Peer, Peer];
    const secret = (await onNode(a.node, async () => (await q<{ space_id: string }>(`SELECT space_id::text FROM content_nodes WHERE id = $1`, [peers.secretNote])).rows[0]!)).space_id;
    const space = (await onNode(a.node, async () => (await q<{ id: string }>(
      `SELECT space_id::text AS id FROM space_members WHERE actor_id = $1 AND space_id <> $2 AND space_id <> $3 LIMIT 1`, [a.owner.id, a.space, secret])).rows[0]!)).id;
    const note = await makeNote(a, space);
    const id = await pointAtTop(a, note, "v1");
    const labelOnB = async () => (await shortcutsOn(b, [id]))[0]?.prefix;
    const relabel = (label: string) => onNode(a.node, () => writeAsOwner(a, `UPDATE note_pointers SET display_prefix = $1 WHERE id = $2 AND workspace_id = $3`, [label, id, a.ws]));
    const unreached = async (label: string, kept: string) => {
      await relabel(label);
      const bundle = await bundleFor(a, b);
      expect(JSON.stringify(bundle), `nothing of "${label}" leaves A`).not.toContain(label);
      await take(b, bundle);
      expect(await labelOnB()).toBe(kept);
    };
    await exchange(a, b);
    expect(await labelOnB()).toBe("v1");

    await onNode(a.node, () => writeAsOwner(a, `DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [space, a.owner.id]));
    await unreached("while-removed", "v1");
    await onNode(a.node, () => writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [space, a.owner.id]));
    await exchange(a, b);
    expect(await labelOnB(), "given back").toBe("while-removed");

    const moveTo = (to: string) => onNode(a.node, () => writeAsOwner(a, `UPDATE content_nodes SET space_id = $1, written_space_id = $1 WHERE id = $2 AND workspace_id = $3`, [to, note, a.ws]));
    await moveTo(secret);
    await unreached("while-moved", "while-removed");
    await moveTo(space);
    await exchange(a, b);
    expect(await labelOnB(), "moved back").toBe("while-moved");
  }, 600_000);

  it.each([["C", "A"], ["A", "C"]])("removed on two nodes (%s first, then %s), pinned again on A: C's removal does not take the new pin, and all three keep it", async (first, second) => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const note = await makeNote(a);
    const id = await pointAtTop(a, note, "v1");
    await exchange(a, b);
    await exchange(a, c);
    const by: Record<string, Peer> = { A: a, C: c };
    for (const p of [by[first]!, by[second]!]) await onNode(p.node, () => p.call("DELETE", `/api/pointers/${id}`));
    expect(await pointAtTop(a, note, "again"), "control: the same pointer").toBe(id);
    const pinned = await shortcutsOn(a, [id]);
    expect(pinned.map((r) => r.prefix), "control: A shows it").toEqual(["again"]);

    await exchange(c, a);
    expect(await shortcutsOn(a, [id]), "A, after C's removal arrives").toEqual(pinned);
    for (let r = 0; r < 3; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    for (const p of [a, b, c]) expect(await shortcutsOn(p, [id]), p.name).toEqual(pinned);
    await assertCanonicalStores(peers, { label: "pinned again" });
    for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);


  it("its target deleted for good takes it on every node; the note made again under its id can be pinned at the top again, and the pin reaches all three", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const note = await makeNote(a);
    const id = await pointAtTop(a, note, "v1");
    await exchange(a, b);
    await exchange(a, c);
    const everywhere = async () => { for (let r = 0; r < 3; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y); };
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${note}`));
    await onNode(a.node, async () => {
      const plan = await a.call("GET", `/api/nodes/${note}/purge-preview`);
      await a.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    await everywhere();
    for (const p of [a, b, c]) expect(await shortcutsOn(p, [id]), `${p.name}: gone with its note`).toEqual([]);

    await onNode(a.node, () => a.call("POST", "/api/nodes", { id: note, title: "made again", markdown: "x", space_id: a.space }));
    expect(await pointAtTop(a, note, "after"), "control: the same pointer").toBe(id);
    const pinned = await shortcutsOn(a, [id]);
    await everywhere();
    for (const p of [a, b, c]) expect(await shortcutsOn(p, [id]), p.name).toEqual(pinned);
    await assertCanonicalStores(peers, { label: "target made again" });
  }, 600_000);

  // Issue #2756: B's removal replaced C's without having seen the pin C made again, and B's own new pin then copied marks of a creation that was gone. Every
  // bundle of B was refused from there on (`says it wrote 1 parts and the package holds 2`), another note's changes included.
  it.each(["at the top", "under a note"])("pinned on three nodes (%s), removed and pinned again on C, removed on B, C to B, pinned again on B: B's bundles are taken, a new note with them", async (place) => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const [target, parent] = [await makeNote(a), await makeNote(a)];
    const pin = async (p: Peer, label: string) => String((await onNode(p.node, () => p.call("POST", "/api/pointers", {
      target_id: target, parent_id: place === "at the top" ? null : parent, display_prefix: label }))).id);
    const unpin = (p: Peer) => onNode(p.node, () => p.call("DELETE", `/api/pointers/${id}`));
    const id = await pin(a, "v1");
    await exchange(a, b);
    await exchange(a, c);

    await unpin(c);
    expect(await pin(c, "again on C"), "control: the same pointer").toBe(id);
    await unpin(b);
    await exchange(c, b);
    await pin(b, "again on B");
    const later = await makeNote(b);

    for (let r = 0; r < 3; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    const shown = await shortcutsOn(b, [id]);
    expect(shown.map((r) => r.id)).toEqual([id]);
    for (const p of [a, c]) {
      expect(await shortcutsOn(p, [id]), p.name).toEqual(shown);
      expect(await onNode(p.node, async () => (await q(`SELECT id FROM content_nodes WHERE id = $1`, [later])).rowCount), `${p.name}: the note B made after`).toBe(1);
    }
    await assertCanonicalStores(peers, { label: `pinned again ${place}` });
    for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);

  // Issue #3241: the row is gone and its key is the pointer's own id, so which notes it joined has to be kept for the removal to be judged.
  it.each(["at the top", "under a note the operator reads"])("removed while its target is out of the operator's reach (%s): nothing of the removal leaves A; it arrives when the reach is back", async (place) => {
    const peers = await threePeers(open);
    const [a, b] = peers as unknown as [Peer, Peer, Peer];
    const parent = place === "at the top" ? null : await makeNote(a);
    const insert = (target: string, label: string) => onNode(a.node, () => writeAsOwner(a,
      `INSERT INTO note_pointers (id, workspace_id, parent_id, target_id, order_key, display_prefix) VALUES ($1, $2, $3, $4, 'a0', $5)`, [randomUUID(), a.ws, parent, target, label]));
    const idFor = (target: string) => onNode(a.node, async () => (await q<{ id: string }>(
      `SELECT id::text FROM note_pointers WHERE workspace_id = $1 AND target_id = $2 AND parent_id IS NOT DISTINCT FROM $3`, [a.ws, target, parent])).rows[0]!.id);
    const remove = (id: string) => onNode(a.node, () => writeAsOwner(a, `DELETE FROM note_pointers WHERE id = $1 AND workspace_id = $2`, [id, a.ws]));
    const sentOf = async (id: string) => JSON.stringify((await bundleFor(a, b)).items).includes(id);

    // never readable: no node ever got the row
    await insert(peers.secretNote!, "never seen");
    const never = await idFor(peers.secretNote!);
    await remove(never);
    expect(await stampsOn(a, never), "control: A keeps the removal").not.toEqual([]);
    expect(await sentOf(never), "never readable").toBe(false);

    // held by B, then out of reach, then removed
    const secret = (await onNode(a.node, async () => (await q<{ space_id: string }>(`SELECT space_id::text FROM content_nodes WHERE id = $1`, [peers.secretNote])).rows[0]!)).space_id;
    const note = await makeNote(a);
    await insert(note, "once seen");
    const once = await idFor(note);
    await exchange(a, b);
    expect((await shortcutsOn(b, [once])).length, "control: B holds it").toBe(1);
    const moveTo = (to: string) => onNode(a.node, () => writeAsOwner(a, `UPDATE content_nodes SET space_id = $1, written_space_id = $1 WHERE id = $2 AND workspace_id = $3`, [to, note, a.ws]));
    await moveTo(secret);
    await remove(once);
    expect(await sentOf(once), "out of reach").toBe(false);
    await exchange(a, b);
    expect((await shortcutsOn(b, [once])).length, "B still holds what it had").toBe(1);

    await moveTo(a.space);
    await exchange(a, b);
    expect(await shortcutsOn(b, [once]), "reach back: the removal arrives").toEqual([]);
    expect(await stampsOn(b, once)).toEqual(await stampsOn(a, once));
  }, 600_000);

});
