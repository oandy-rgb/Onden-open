// Issue #2550 (stampedDbVsModel seed 105041), written out with no randomness, on two nodes. A pointer hangs on two notes (its parent and its target) and its row
// key is its own id, so the key does not name them. B deletes the target N for good without having seen the pointer; the pointer then reaches B while N is dead
// there, and B keeps it, values and all, as N's rescue (stamps only: B has no N to hang a row on). A, which made the pointer, then deletes N for good itself:
// A's delete held the pointer (permanent-delete redesign §2.11 `purge`: a hanging row is a set of units of its note), so the model ends it on every node that
// takes that delete. B must drop it when A's delete arrives. Before the fix B could not tell which notes a pointer it held only as stamps hung on (sync_hung_notes
// reads them from the pointer's row, which is not there), so A's delete never reached it: B kept the pointer forever, and a full resend from B stored it again
// on A (the ending's 「sending everything again stored …」). Now the pointer's creation says the notes it hangs on (`meta.on`, migration 296, data shape 35),
// and travels with it, through a third node too (stampedSawThreeNodes seeds 455544, 497995, 712514: the last three cases here).
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { previewSqlOf } from "./helpers/versionsPreview.js";
import { makeCaller, openNode } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { bundleFor, exchange, resendAll, take, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The units `p` holds of the pointer (stamps and heads), as `field origin:seq`. */
const pointerStamps = (p: Peer, pointer: string) => onNode(p.node, async () => (await q<{ u: string }>(
  `SELECT field AS u FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2
   UNION ALL SELECT field FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 ORDER BY 1`, [p.ws, pointer])).rows.map((r) => r.u));

const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});

async function pointerKeptThenHeld(): Promise<{ a: Peer; b: Peer; pointer: string }> {
  const [a, b] = await threePeers(open);
  const made = async (title: string) => String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: a!.space }))).id);
  // 1. A makes N and M; B gets them
  const note = await made("N"), under = await made("M");
  await exchange(a!, b!);
  // 2. B deletes N for good; it has never seen a pointer at it
  await purge(b!, note);
  // 3. A points at N from under M; B takes the pointer while N is dead there: N's rescue, kept as stamps only
  const pointer = String((await onNode(a!.node, () => a!.call("POST", "/api/pointers", { target_id: note, parent_id: under }))).id);
  await exchange(a!, b!);
  expect(await pointerStamps(b!, pointer), "B keeps the pointer as N's rescue (B's delete had not held it)").toEqual(["*", "prefix", "sort"]);
  // 4. A deletes N for good, holding its own pointer; B takes that delete
  await purge(a!, note);
  await exchange(a!, b!);
  return { a: a!, b: b!, pointer };
}

describe.skipIf(!isTestDb)("a row on two notes that a node keeps as stamps only is ended by a later delete that held it (issue #2550)", () => {
  it("B drops the pointer when A's delete, which held it, arrives: it is no one's rescue any more", async () => {
    const { a, b, pointer } = await pointerKeptThenHeld();
    expect(await pointerStamps(a, pointer), "A: its own delete ended it").toEqual([]);
    expect(await pointerStamps(b, pointer), "B: A's delete held it, so it ends here too").toEqual([]);
  }, 600_000);

  it("after both ways, a full resend stores nothing either way", async () => {
    const { a, b } = await pointerKeptThenHeld();
    for (let r = 0; r < 2; r++) { await exchange(a, b); await exchange(b, a); }
    for (const [from, to] of [[b, a], [a, b]] as const) {
      const all = await resendAll(from, to);
      expect(all.stored, `${from.name} to ${to.name}, everything again`).toBe(0);
    }
  }, 600_000);

  it("control: a delete that had NOT held the pointer leaves it kept on both nodes alike", async () => {
    const [a, b] = await threePeers(open);
    const made = async (title: string) => String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: a!.space }))).id);
    const note = await made("N"), under = await made("M");
    await exchange(a!, b!);
    // A points at N, then B (which has not seen the pointer) deletes N for good; A takes B's delete
    const pointer = String((await onNode(a!.node, () => a!.call("POST", "/api/pointers", { target_id: note, parent_id: under }))).id);
    await purge(b!, note);
    await exchange(b!, a!);
    await exchange(a!, b!);
    expect(await pointerStamps(a!, pointer), "A: N's rescue").toEqual(["*", "prefix", "sort"]);
    expect(await pointerStamps(b!, pointer), "B: the same").toEqual(["*", "prefix", "sort"]);
  }, 600_000);

  // Through a third node (stampedSawThreeNodes seed 497995): C takes the pointer with its values (N dead there: N's rescue) and passes it to A as stamps only (a
  // bundle carries no values of a row its sender does not hold). A names its notes from its creation (`meta.on`), so B's delete, which held it, ends it on A too.
  it("relayed as stamps only: the node that took it from a node that could not send its values ends it too when a delete that held it arrives", async () => {
    const [a, b, c] = await threePeers(open);
    const made = async (title: string) => String((await onNode(b!.node, () => b!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: b!.space }))).id);
    const note = await made("N"), under = await made("M");
    for (const p of [a!, c!]) await exchange(b!, p);
    const pointer = String((await onNode(b!.node, () => b!.call("POST", "/api/pointers", { target_id: note, parent_id: under }))).id);
    // C deletes N for good without having seen the pointer; then takes it from B (N's rescue, values and all); then A takes C's delete and the pointer from C
    await purge(c!, note);
    await exchange(b!, c!);
    await exchange(c!, a!);
    expect(await pointerStamps(a!, pointer), "A keeps it as N's rescue").toEqual(["*", "prefix", "sort"]);
    // B deletes N for good, holding its pointer; both take that delete
    await purge(b!, note);
    for (const p of [c!, a!]) await exchange(b!, p);
    expect(await pointerStamps(c!, pointer), "C: B's delete held it").toEqual([]);
    expect(await pointerStamps(a!, pointer), "A: the same, though it took the pointer as stamps only").toEqual([]);
  }, 600_000);

  // stampedSawThreeNodes seed 455544, the negative control the owner asked to keep: before the creation said its notes, EVERY node failed to name a pointer it
  // held only as stamps, the deleter too, so all three kept it alike (wrong by the model, but alike). A fix that let only some nodes name it (the deleter, which
  // took it with its values, and not the node it was relayed to) turned that into three nodes that disagree. Here the deleter itself holds the pointer only as
  // stamps and its own purge must hold it; the node it was relayed to must end it too.
  it("a pointer kept as stamps only and relayed on: the delete of its OTHER note by the node that keeps it ends it on all three", async () => {
    const [a, b, c] = await threePeers(open);
    const made = async (title: string) => String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: a!.space }))).id);
    const note = await made("N"), under = await made("M");
    for (const p of [b!, c!]) await exchange(a!, p);
    const pointer = String((await onNode(a!.node, () => a!.call("POST", "/api/pointers", { target_id: note, parent_id: under }))).id);
    // C deletes the target N for good without having seen the pointer, then takes it from A (N's rescue) and relays it to B as stamps only
    await purge(c!, note);
    await exchange(a!, c!);
    await exchange(c!, b!);
    expect(await pointerStamps(a!, pointer), "A holds the pointer (its row is here: its fields follow its creation)").toEqual(["*"]);
    for (const p of [b!, c!]) expect(await pointerStamps(p, pointer), `${p.name} keeps the pointer as N's rescue, values and all`).toEqual(["*", "prefix", "sort"]);
    // C deletes the parent M for good: its delete holds the pointer it keeps (the pointer hangs on M too)
    await purge(c!, under);
    for (const p of [a!, b!]) await exchange(c!, p);
    for (const p of [a!, b!, c!]) expect(await pointerStamps(p, pointer), `${p.name}: C's delete of M held it`).toEqual([]);
  }, 600_000);

  // stampedDbVsModel seed 73070. Two deletes of the same generation of the parent P: C's held the pointer, B's had not. A and B know only B's, so they keep the
  // pointer as P's rescue (stamps only, values and all). C's delete then reaches them in the same bundle that brings P made again (a new generation): it ends
  // the pointer there, as on C, though the note this bundle brings is alive. Before, a node re-judged what it held of a dead note only when a bundle left the
  // note dead: A and B kept the pointer, and a full resend dropped it there without saying so and stored it again on C.
  it("a delete that held the pointer arrives with its note made again: the nodes that kept it as the rescue of another delete end it too", async () => {
    const [a, b, c] = await threePeers(open);
    const made = async (title: string) => String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: a!.space }))).id);
    const parent = await made("P"), target = await made("T");
    for (const p of [b!, c!]) await exchange(a!, p);
    // C points at T from under P; A takes it with its row
    const pointer = String((await onNode(c!.node, () => c!.call("POST", "/api/pointers", { target_id: target, parent_id: parent }))).id);
    await exchange(c!, a!);
    // C deletes P for good, holding the pointer; B deletes P for good, never having seen it; C makes P again under the same id
    await purge(c!, parent);
    await purge(b!, parent);
    await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: parent, title: "P again", markdown: "again", space_id: c!.space }));
    // B takes the pointer from A (P dead there by its own delete, which had not held it), A takes B's delete: both keep it as P's rescue
    await exchange(a!, b!);
    await exchange(b!, a!);
    for (const p of [a!, b!]) expect(await pointerStamps(p, pointer), `${p.name} keeps the pointer as the rescue of B's delete`).toEqual(["*", "prefix", "sort"]);
    expect(await pointerStamps(c!, pointer), "control: C's own delete ended it").toEqual([]);
    // C's delete, which held it, arrives with P made again
    for (const p of [a!, b!]) await exchange(c!, p);
    for (const p of [a!, b!]) expect(await pointerStamps(p, pointer), `${p.name}: C's delete held it`).toEqual([]);
    for (const [from, to] of [[a!, b!], [b!, a!], [a!, c!], [c!, a!], [b!, c!], [c!, b!]] as const) await exchange(from, to);
    for (const [from, to] of [[a!, b!], [a!, c!], [b!, a!], [b!, c!], [c!, a!], [c!, b!]] as const) {
      expect((await resendAll(from, to)).stored, `${from.name} to ${to.name}, everything again`).toBe(0);
    }
    for (const p of [a!, b!, c!]) expect(await pointerStamps(p, pointer), `${p.name}: nothing of it after the full resends`).toEqual([]);
  }, 600_000);

  it("a pointer's creation says its parent and its target, in that order; the door refuses `meta.on` in another form", async () => {
    const [a, b] = await threePeers(open);
    const made = async (title: string) => String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title, markdown: "a note", space_id: a!.space }))).id);
    const note = await made("N"), under = await made("M");
    const pointer = String((await onNode(a!.node, () => a!.call("POST", "/api/pointers", { target_id: note, parent_id: under }))).id);
    const on = await onNode(a!.node, async () => (await q<{ on: unknown }>(`SELECT meta -> 'on' AS on FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 AND field = '*'`, [a!.ws, pointer])).rows[0]?.on);
    expect(on).toEqual([under, note]);
    // the same bundle with the pointer's creation saying one note only: refused before anything is written
    const bundle = await bundleFor(a!, b!);
    const creation = bundle.items.flatMap((x) => (x.kind === "row" ? x.stamps : [x.stamp])).find((st) => st.label === "note_pointers" && st.field === "*" && !st.deleted);
    expect(creation?.meta, "control: the creation travels with its notes").toMatchObject({ on: [under, note] });
    (creation!.meta as { on: unknown }).on = [note];
    expect(await take(b!, bundle).then(() => null, (e: { code?: string }) => e.code)).toBe("bundle_malformed");
    expect(await onNode(b!.node, async () => (await q(`SELECT 1 FROM note_pointers WHERE id = $1`, [pointer])).rows.length), "nothing of it was written").toBe(0);
    await exchange(a!, b!);
  }, 600_000);

  it("migration 296 on a server of the production shape: the read-only preview in its header counts exactly the creations the backfill gives `meta.on`", async () => {
    const node = await openNode("hung-on-backfill");
    open.push(node);
    await onNode(node, async () => {
      const ws = await getWorkspaceId();
      const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
      const space = await makeSpace(ws, "Backfill", [{ id: owner.id, permission: "edit" }]);
      const call = makeCaller(owner);
      const made = async (title: string) => String((await call("POST", "/api/nodes", { title, markdown: "a", space_id: space })).id);
      const [n1, n2, n3] = [await made("N1"), await made("N2"), await made("N3")];
      const p1 = String((await call("POST", "/api/pointers", { target_id: n1, parent_id: n2 })).id);
      const p2 = String((await call("POST", "/api/pointers", { target_id: n3, parent_id: n2 })).id);
      // as before migration 296: no creation says its notes
      await seedQ(`UPDATE sync_stamps SET meta = NULLIF(meta - 'on', '{}'::jsonb) WHERE workspace_id = $1 AND field = '*' AND meta ? 'on'`, [ws]);
      const count = previewSqlOf("296_hanging_rows_keep_their_notes.sql").trim().replace(/;$/, "");
      const counted = async () => (await q<{ table_name: string; creations_to_fill: string }>(count)).rows.map((r) => `${r.table_name}: ${r.creations_to_fill}`);
      const withOn = async () => (await q<{ t: string; n: string }>(`SELECT t, count(*)::text AS n FROM (SELECT table_name AS t FROM sync_stamps WHERE workspace_id = $1 AND field = '*' AND meta ? 'on'
        UNION ALL SELECT table_name FROM sync_stamp_heads WHERE workspace_id = $1 AND field = '*' AND meta ? 'on') x GROUP BY 1 ORDER BY 1`, [ws])).rows.map((r) => `${r.t}: ${r.n}`);
      expect(await withOn(), "control: no creation says its notes").toEqual([]);
      const previewed = await counted();
      expect(previewed, "the two pointers are counted").toContain("note_pointers: 2");
      await rerunMigration("296_hanging_rows_keep_their_notes");
      expect(await withOn(), "what the backfill filled is what the preview counted").toEqual(previewed);
      const on = async (id: string) => (await q<{ on: unknown }>(`SELECT meta -> 'on' AS on FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 AND field = '*'`, [ws, id])).rows[0]?.on;
      expect(await on(p1), "parent, then target").toEqual([n2, n1]);
      expect(await on(p2)).toEqual([n2, n3]);
      expect(await counted(), "none left to fill").toEqual([]);
    });
  }, 600_000);
});
