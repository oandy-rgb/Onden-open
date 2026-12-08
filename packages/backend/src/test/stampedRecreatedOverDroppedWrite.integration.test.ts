// A note deleted for good on B and made again there under the same id, while A, which had not seen the delete, changed its title (README of spine/stampedMerge,
// 「重建的列在收件那台多一個欄位標記」 in 「接上傳輸前必須完成」 until issue #2019). Found by stampedSawThreeNodes, seed 977753 (base 977753), shrunk to this:
//   1. A makes N; B takes it.            2. B deletes N for good.        3. A, not knowing, changes N's title.
//   4. A's title reaches B: B holds no row N, so it keeps no field unit of it (dbRows.ts dropFieldUnits, 「沒有那一列的欄位跟著 `*`」): the write is dropped.
//   5. B makes N again under its id (the creation's saw covers what B held of N: not A's title write).
//   6. The creation reaches A: A's title write is not covered by it, so A keeps it as another head (and a stamp row for the field, as every unit with a head).
// No exchange sent A's title write to B again (it is below B's `have`), so the two held different heads for ever (the values were the same). Since generations
// (permanent-delete redesign batch 3, migration 262): B's N is generation 2, A's title write is of generation 1, so it is a head on neither node: A's N goes when
// the new one reaches it and is made again from it. Nothing is sent again. (The write A made after the delete it had not seen is its rescue: dbRescue.ts.)
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.

import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, nodeIdOf, peerOf, peerStateOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NOTE = "f9a7f9a7-f9a7-4f9a-8f9a-f9a7f9a7f977";

async function recreatedOverADroppedTitle(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  await onNode(a.node, () => a.call("POST", "/api/nodes", { id: NOTE, title: "Made on A", markdown: "", space_id: a.space }));
  await exchange(a, b);
  await onNode(b.node, async () => {
    await b.call("DELETE", `/api/nodes/${NOTE}`);
    const plan = (await b.call("GET", `/api/nodes/${NOTE}/purge-preview`)) as { ids: string[] };
    await b.call("POST", `/api/nodes/${NOTE}/purge`, { expected_ids: plan.ids });
  });
  await onNode(a.node, () => a.call("PATCH", `/api/nodes/${NOTE}`, { title: "Changed on A" }));
  await exchange(a, b); // B holds no N: A's title write is dropped there
  await onNode(b.node, () => b.call("POST", "/api/nodes", { id: NOTE, title: "Made again on B", markdown: "", space_id: b.space }));
  for (let r = 0; r < 3; r++) { await exchange(b, a); await exchange(a, b); }
  return { a, b };
}
/** N's stamps and other heads on `p`, as text that compares byte for byte. */
const unitsOf = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || field || ' ' || origin || ':' || seq || ' ' || saw::text AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2
   UNION ALL SELECT 'h ' || field || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(value, '-') FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2
   ORDER BY 1`, [p.ws, NOTE])).rows.map((x) => x.r));
const titleOf = (p: Peer) => onNode(p.node, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [NOTE])).rows[0]?.t);

describe.skipIf(!isTestDatabase())("a note made again under its id over a field write the maker dropped", () => {
  it("the new generation's title on both, and A's title write of the first generation is a head on neither", async () => {
    const { a, b } = await recreatedOverADroppedTitle();
    for (const p of [a, b]) expect(await titleOf(p), `${p.name} shows the new generation's title`).toBe("Made again on B");
    const [onA, onB] = [await unitsOf(a), await unitsOf(b)];
    for (const [name, on] of [["A", onA], ["B", onB]] as const) expect(on.some((u) => u.includes("Changed on A")), `${name} keeps nothing of A's title write`).toBe(false);
  }, 300_000);
  it("A and B hold the same stamps and heads of N", async () => {
    const { a, b } = await recreatedOverADroppedTitle();
    expect(await unitsOf(b)).toEqual(await unitsOf(a));
  }, 300_000);
});

// Issue #2040 (stampedSawThreeNodes, seed 287650), shrunk to this. A creation value that says what the winner says was left out by storeUnit even beside a stamp row
// of the field, but a field with a stamp row is never read from its creation (dbUnits.ts readUnit, the stamp trigger's `saw`): the creation value was a head on one node
// and gone on another, and the next write there did not say it had seen it.
//   1. A makes X and puts it in the trash; B and C take it.    2. A takes X out of the trash (A's `deleted` write), not sent yet.
//   3. B deletes X for good and makes it again under its id (B's creation: its `deleted` value is "not deleted").
//   4. B and A exchange (A sends X again: it held X alive and had not seen the delete). On A the creation is the winner, A's write a head beside it.
//   5. C, not knowing, takes X out of the trash too (C's `deleted` write, later than B's creation); B and C exchange. On B and C, C's write wins; B's creation
//      value says the same ("not deleted"): it was left out there, and nothing read it back.
//   6. B puts X in the trash: its write said it had seen C's and A's writes but not its own creation, so A, which held the creation as a head, kept it as a
//      conflict for ever; B and C held none.
const X = "f9a8f9a8-f9a8-4f9a-8f9a-f9a8f9a8f988";
/** X's `deleted` writes of the generation it is in (`earlier`: of the generations before it, its rescue, with their values). */
const deletedUnitOf = (p: Peer, earlier = false) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's|' || origin || ':' || seq || '|' || saw::text || '|' || COALESCE(kept_value ->> 'text', '-') AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted' AND (gen < sync_note_gen($1, $2::uuid)) = $3
   UNION ALL SELECT 'h|' || origin || ':' || seq || '|' || saw::text || '|' || COALESCE(value, '-') FROM sync_stamp_heads
    WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted' AND (gen < sync_note_gen($1, $2::uuid)) = $3
   ORDER BY 1`, [p.ws, X, earlier])).rows.map((x) => x.r));

describe.skipIf(!isTestDatabase())("a creation value beside a stamp row of its field, saying what the winner says", () => {
  it("restored on A and on C without the delete for good, made again on B, trashed on B: the same stamps and heads on all three, and B's trash saw its creation", async () => {
    const [a, b, c] = (await threePeers(open)) as Peer[] as [Peer, Peer, Peer];
    const call = (p: Peer, method: string, path: string, body?: unknown) => onNode(p.node, () => p.call(method, path, body));
    await call(a, "POST", "/api/nodes", { id: X, title: "X", markdown: "", space_id: a.space });
    await call(a, "DELETE", `/api/nodes/${X}`);
    await exchange(a, b); await exchange(a, c);
    await call(a, "POST", `/api/nodes/${X}/undelete`);
    const plan = (await call(b, "GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
    await call(b, "POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
    await call(b, "POST", "/api/nodes", { id: X, title: "X made again", markdown: "", space_id: b.space });
    await exchange(b, a); await exchange(a, b);
    await call(c, "POST", `/api/nodes/${X}/undelete`);
    await exchange(b, c); await exchange(c, b);
    await call(b, "DELETE", `/api/nodes/${X}`);
    for (let r = 0; r < 3; r++) for (const [x, y] of [[a, b], [a, c], [b, a], [b, c], [c, a], [c, b]] as const) await exchange(x, y);
    const bId = await nodeIdOf(b);
    const onB = await deletedUnitOf(b);
    expect(onB, "B's trash is the one write of X's `deleted` in the second generation and it saw B's own creation").toHaveLength(1);
    expect(JSON.parse(onB[0]!.split("|")[2]!)[bId], "B's trash saw its creation").toBeGreaterThan(0);
    expect(await deletedUnitOf(a)).toEqual(onB);
    expect(await deletedUnitOf(c)).toEqual(onB);
    // A's and C's restores are of the first generation and B's delete for good had not held them: the first generation's rescue (batch 4), kept with their
    // values on all three alike
    const rescue = await deletedUnitOf(b, true);
    expect(rescue.map((r) => `${r.split("|")[1]!.split(":")[0]} ${r.split("|")[3]}`).sort(), "A's and C's restores, \"not deleted\"").toEqual(
      [`${await nodeIdOf(a)} false`, `${await nodeIdOf(c)} false`].sort());
    expect(await deletedUnitOf(a, true)).toEqual(rescue);
    expect(await deletedUnitOf(c, true)).toEqual(rescue);
    const [sa, sb, sc] = [await peerStateOf(a), await peerStateOf(b), await peerStateOf(c)];
    expect(JSON.stringify(sb.heads), "B against A: heads").toBe(JSON.stringify(sa.heads));
    expect(JSON.stringify(sc.heads), "C against A: heads").toBe(JSON.stringify(sa.heads));
    expect(JSON.stringify(sb.stamps), "B against A: stamps").toBe(JSON.stringify(sa.stamps));
    expect(JSON.stringify(sc.stamps), "C against A: stamps").toBe(JSON.stringify(sa.stamps));
  }, 600_000);
});

// Issue #2129 (stampedRows, seeds 1162341960, 897591849, 1769478350), the shape on two databases: B changes a field of Y without having seen that A deleted Y for good
// and made it again. Since generations (migration 262): B's write is of the first generation and the new creation is of the second, so B's write is a head on
// neither node (it is the rescue of the first generation, dbRescue.ts), and both show the new creation's value, as the pure store does (store.ts).
const Y = "f9a9f9a9-f9a9-4f9a-8f9a-f9a9f9a9f999";
const titleUnitOf = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || origin || ':' || seq || ' ' || saw::text AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'
   UNION ALL SELECT 'h ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(value, '-') FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'
   ORDER BY 1`, [p.ws, Y])).rows.map((x) => x.r));
const titleOfY = (p: Peer) => onNode(p.node, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [Y])).rows[0]?.t);

describe.skipIf(!isTestDatabase())("a row made again over a field write the deleter had not seen, on two databases", () => {
  it("the new creation's value on both, B's write of the first generation a head on neither, and both hold the same stamps and heads", async () => {
    const [na, nb] = [await openNode("a"), await openNode("b")];
    open.push(na, nb);
    const world = await buildSourceWorld(na);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const a = peerOf("A", na, world), b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    const call = (p: Peer, method: string, path: string, body?: unknown) => onNode(p.node, () => p.call(method, path, body));
    await call(a, "POST", "/api/nodes", { id: Y, title: "Made on A", markdown: "", space_id: a.space });
    await exchange(a, b);
    await call(b, "PATCH", `/api/nodes/${Y}`, { title: "Changed on B" });
    await call(a, "DELETE", `/api/nodes/${Y}`);
    const plan = (await call(a, "GET", `/api/nodes/${Y}/purge-preview`)) as { ids: string[] };
    await call(a, "POST", `/api/nodes/${Y}/purge`, { expected_ids: plan.ids });
    await call(a, "POST", "/api/nodes", { id: Y, title: "Made again on A", markdown: "", space_id: a.space });
    for (let r = 0; r < 3; r++) { await exchange(b, a); await exchange(a, b); }
    for (const p of [a, b]) {
      expect(await titleOfY(p), `${p.name} shows the new creation's title`).toBe("Made again on A");
      expect((await titleUnitOf(p)).some((u) => u.includes("Changed on B")), `${p.name} keeps nothing of B's title write of the first generation`).toBe(false);
    }
    expect(await titleUnitOf(b)).toEqual(await titleUnitOf(a));
    await expectSame(a, b, "made again over B's unseen title");
  }, 300_000);
});
