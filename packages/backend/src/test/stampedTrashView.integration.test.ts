// Rule 4.9 for a parent IN THE TRASH, as the reads see it (migration 300 trashed_with; spine/stampedMerge/dbRows.ts showTrashView; item 24 of
// docs/architecture/proposals/own-node-transport-2026-11-22.md §4.2). The desktop (B), offline, makes a note under P; the phone's server (A) puts P in the
// trash. After they exchange, on both nodes the note is in the trash with P: the note read says 404, the readable set a phone's mirror syncs (GET
// /api/sync/membership) leaves it out, the trash list shows P (and not the note on its own), and restoring P brings the note back, on both nodes. Before this,
// the note stayed an ordinary live note on both, under a parent in the trash.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, makeRng, markWorld, peerOf, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const noNew = { weights: { title: 0, body: 0, move: 0, reorder: 0, trash: 0, undelete: 0, purge: 0, recreate: 0 } } as const;

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A holds the world (the server the phone reads); B joined it by snapshot (the desktop). */
async function pair(seed: number): Promise<{ a: Peer; b: Peer; world: Awaited<ReturnType<typeof buildSourceWorld>> }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await writeFor(a, makeRng(700 + seed), 8, noNew);
  await fillFrom(nb, world, await capture(na, world, 12_000));
  const b = peerOf("B", nb, world);
  await admit(a, b);
  return { a, b, world };
}

const firstNote = (p: Peer) => onNode(p.node, async () => (await q<{ id: string }>(
  `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND source_type = 'manual' AND node_type = 'content' AND parent_id IS NULL AND title LIKE 'A %' ORDER BY created_at LIMIT 1`, [p.ws])).rows[0]!.id);
/** What a reader is answered for the note: the note read (404 when it is not live), and whether it is in the readable set a device's copy syncs. */
const seen = (p: Peer, id: string) => onNode(p.node, async () => {
  const read = await p.call("GET", `/api/nodes/${id}`).then(() => "live", (e: Error) => `refused ${/→ (\d+)/.exec(e.message)?.[1] ?? e.message}`);
  const ids: string[] = [];
  for (let cursor = ""; ;) {
    const page = await p.call("GET", `/api/sync/membership?cursor=${encodeURIComponent(cursor)}&limit=500`) as { ids: string[]; next_cursor: string | null };
    ids.push(...page.ids);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return { read, synced: ids.includes(id) };
});
const trashList = (p: Peer) => onNode(p.node, async () => ((await p.call("GET", "/api/history/deleted")) as { notes: { id: string }[] }).notes.map((n) => n.id));
const trashedWith = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ w: string | null }>(`SELECT trashed_with::text AS w FROM content_nodes WHERE id = $1`, [id])).rows[0]?.w ?? null);
const epoch = (p: Peer) => onNode(p.node, async () => (await q<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [p.ws])).rows[0]!.e);

describe.skipIf(!isTestDb)("4.9: a note made under a parent another device put in the trash is in the trash with it (the reads)", () => {
  it("B makes C under P offline, A puts P in the trash: after the exchange C is in the trash with P on both nodes, and comes back with P on both", async () => {
    const { a, b } = await pair(1);
    const parent = await firstNote(a);
    const child = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000024", title: "made offline under P", markdown: "words", space_id: b.space, parent_id: parent })).id as string);
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${parent}`));
    const epochBefore = await epoch(a);
    await exchange(b, a); await exchange(a, b);
    // the note is in the trash with P on both: not read as live, not in the set a device's copy holds
    expect(await seen(a, child)).toEqual({ read: "refused 404", synced: false });
    expect(await seen(b, child)).toEqual({ read: "refused 404", synced: false });
    expect([await trashedWith(a, child), await trashedWith(b, child)]).toEqual([parent, parent]);
    // the phone's mirror re-reads its set: the epoch moved where the note went into the trash
    expect(BigInt(await epoch(a))).toBeGreaterThan(BigInt(epochBefore));
    // the trash shows P, and the note goes with it (not as a note of its own)
    for (const p of [a, b]) { const list = await trashList(p); expect(list).toContain(parent); expect(list).not.toContain(child); }
    await expectSame(a, b, "after the trash");

    // restoring P on B brings C back on B, and on A once A takes it
    await onNode(b.node, () => b.call("POST", `/api/nodes/${parent}/undelete`, {}));
    expect(await seen(b, child)).toEqual({ read: "live", synced: true });
    await exchange(b, a); await exchange(a, b);
    expect(await seen(a, child)).toEqual({ read: "live", synced: true });
    expect([await trashedWith(a, child), await trashedWith(b, child)]).toEqual([null, null]);
    await expectSame(a, b, "after the restore");
  }, 300_000);

  it("the delete arrives first and the note later (the other order), and a note under the new note goes too; deleting P for good on A takes them, on both", async () => {
    const { a, b } = await pair(2);
    const parent = await firstNote(a);
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${parent}`));
    const [child, grandchild] = await onNode(b.node, async () => {
      const c = (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000124", title: "under P", markdown: "x", space_id: b.space, parent_id: parent })).id as string;
      const g = (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000224", title: "under the new note", markdown: "y", space_id: b.space, parent_id: c })).id as string;
      return [c, g];
    });
    await exchange(a, b); // B takes the delete first: C and its child are in the trash with P there
    expect(await seen(b, child)).toEqual({ read: "refused 404", synced: false });
    expect(await seen(b, grandchild)).toEqual({ read: "refused 404", synced: false });
    await exchange(b, a);
    expect(await seen(a, grandchild)).toEqual({ read: "refused 404", synced: false });
    await expectSame(a, b, "after both orders");
    // deleting P for good takes what is in the trash with it (no "a live note is under it")
    await onNode(a.node, async () => {
      const preview = await a.call("GET", `/api/nodes/${parent}/purge-preview`) as { ids: string[] };
      expect([...preview.ids].sort()).toEqual([parent, child, grandchild].sort());
      await a.call("POST", `/api/nodes/${parent}/purge`, { expected_ids: preview.ids });
    });
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) {
      const left = await onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE id = ANY($1::uuid[])`, [[parent, child, grandchild]])).rows);
      expect(left).toEqual([]);
    }
    await expectSame(a, b, "after the purge");
  }, 300_000);

  it("a note B made under P and moved out before any exchange (A never held it under P) stays live; the one left under P goes", async () => {
    const { a, b } = await pair(3);
    const parent = await firstNote(a);
    const [inside, movedOut] = await onNode(b.node, async () => {
      const i = (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000324", title: "stays under P", markdown: "x", space_id: b.space, parent_id: parent })).id as string;
      const m = (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000424", title: "moved out", markdown: "x", space_id: b.space, parent_id: parent })).id as string;
      await b.call("PATCH", `/api/nodes/${m}`, { parent_id: null });
      return [i, m];
    });
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${parent}`));
    await exchange(b, a); await exchange(a, b);
    for (const p of [a, b]) {
      expect(await seen(p, inside), `${p.name}: under P`).toEqual({ read: "refused 404", synced: false });
      expect(await seen(p, movedOut), `${p.name}: moved out`).toEqual({ read: "live", synced: true });
    }
    expect([await trashedWith(a, movedOut), await trashedWith(b, movedOut)]).toEqual([null, null]);
    await expectSame(a, b);
  }, 300_000);

  it("a delete here of the note a cut of a loop puts others back under takes them into the trash here too, as on the node that takes it (the cut tree, not parent_id)", async () => {
    const { a, b } = await pair(4);
    // F with C under it, Y with K under it, all on A and taken by B
    const [f, c, y, k] = await onNode(a.node, async () => {
      const mk = async (id: string, title: string, parent?: string) => (await a.call("POST", "/api/nodes", { id, title, markdown: title, space_id: a.space, ...(parent ? { parent_id: parent } : {}) })).id as string;
      const f = await mk("4b4b4b4b-0000-4000-8000-0000000005f0", "F"), c = await mk("4b4b4b4b-0000-4000-8000-0000000005c0", "C", f);
      const y = await mk("4b4b4b4b-0000-4000-8000-0000000005a0", "Y"), k = await mk("4b4b4b4b-0000-4000-8000-0000000005b0", "K", y);
      return [f, c, y, k];
    });
    await exchange(a, b);
    // A moves Y under C; B, later and not having seen it, moves C under Y: the merged parents are a loop, the cut puts C back under F
    await onNode(a.node, () => a.call("PATCH", `/api/nodes/${y}`, { parent_id: c }));
    await new Promise((r) => setTimeout(r, 5));
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${c}`, { parent_id: y }));
    await exchange(a, b); await exchange(b, a);
    await expectSame(a, b, "the loop");
    // A deletes F here: parent_id says C is under Y, so the delete itself takes only F; the cut tree has C, Y and K under F
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${f}`));
    for (const id of [c, y, k]) expect(await trashedWith(a, id), `A, at once: ${id}`).toBe(f);
    await exchange(a, b); await exchange(b, a);
    for (const p of [a, b]) for (const id of [c, y, k]) expect(await seen(p, id), `${p.name}: ${id}`).toEqual({ read: "refused 404", synced: false });
    await expectSame(a, b, "after the delete");
  }, 300_000);

  it("a node that joins A by snapshot after the view holds (a third device) holds the same view: the note in the trash with P there too, and the same reads", async () => {
    const { a, b, world } = await pair(5);
    const parent = await firstNote(a);
    const child = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { id: "4b4b4b4b-0000-4000-8000-000000000524", title: "made offline under P", markdown: "words", space_id: b.space, parent_id: parent })).id as string);
    await onNode(a.node, () => a.call("DELETE", `/api/nodes/${parent}`));
    await exchange(b, a);
    expect(await trashedWith(a, child)).toBe(parent);
    // the snapshot carries trashed_with as A holds it (it is derived, not a unit: carriedColumns.integration.test.ts DERIVED)
    const nc = await openNode("c");
    open.push(nc);
    await fillFrom(nc, world, await capture(a.node!, world, 12_000));
    const c = peerOf("C", nc, world);
    expect(await trashedWith(c, child)).toBe(parent);
    expect(await seen(c, child)).toEqual({ read: "refused 404", synced: false });
    expect(await trashList(c)).toContain(parent);
    await expectSame(a, c, "the node that joined later");
  }, 300_000);
});
