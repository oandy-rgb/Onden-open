// A write that moves a note's `updated_at` without changing any other unit that counts leaves a stamp of the note's `touched` unit, whose value is the time the
// statement wrote (migration 295; issue #2554, the owner's decision 乙 of 2026-12-09). What is proved here, each on nodes that end with the whole digest the same:
//   W  every writer of such a statement, through the path the product takes (a board's cards moved, a function reference's settings changed on its tag; a canvas
//      saved with no title is in updatedAtFollowsStamps), a statement that writes a unit's column with the value it had, and a statement that writes an explicit
//      time (services/backupRestore.ts stampTimes): on the writer `updated_at` is exactly what the statement wrote, as on main; the node that takes it holds the same;
//   S  single server: a write that changes a unit that counts leaves no `touched` stamp and `updated_at` is the stamp's clock, as before; a touch of a note made in
//      the same transaction writes nothing; an explicit time equal to the one `touched` holds moves it by one microsecond (the one case the rule changes a value);
//   C  two nodes that each touch the note before they exchange, in both arrival orders: the later touch is the note's time on both and no conflict is kept
//      (negative control: under "keep every head" the two touches are a conflict); a touch and a title edit: the newer of the two decides, either way round;
//   3  three nodes: a touch, a title edit and another touch on three nodes, exchanged in two orders: the same time on every node.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.

import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerStandInFunction } from "./helpers/registerStandInFunction.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, peerOf, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
import { conflictedNotes } from "../spine/noteConflicts.js";

const nodes: RealNode[] = [];
afterEach(async () => { for (const n of nodes.splice(0)) await n.close().catch(() => undefined); });

/** B joined from A; each takes the other's bundles. */
async function pair(): Promise<[Peer, Peer]> {
  const na = await openNode("a"), nb = await openNode("b");
  nodes.push(na, nb);
  const world = await buildSourceWorld(na);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  return [a, b];
}
const later = () => new Promise((r) => setTimeout(r, 25)); // a later write has a later clock reading
const one = async <T,>(p: Peer, sql: string, params: unknown[]) => onNode(p.node, async () => (await q<{ v: T }>(sql, params)).rows[0]?.v);
const timeOf = (p: Peer, note: string) => one<string>(p, `SELECT updated_at::text AS v FROM content_nodes WHERE id = $1`, [note]);
const touchedOf = (p: Peer, note: string) => one<string | null>(p, `SELECT touched_at::text AS v FROM content_nodes WHERE id = $1`, [note]);
/** The note's own stamps on `p` other than `*`, by field. */
const fieldsStamped = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ f: string }>(
  `SELECT field AS f FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field <> '*' ORDER BY field`, [p.ws, note])).rows.map((r) => r.f));
/** How many heads beside the winner `p` keeps of the note's touch (a conflict a person would be asked about only under "keep every head"). */
const touchHeads = (p: Peer, note: string) => one<string>(p,
  `SELECT count(*)::text AS v FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'touched'`, [p.ws, note]);
/** The time a write's stamp gives the note (the stamp's clock), on `p`. */
const stampTime = (p: Peer, note: string, field: string) => one<string>(p,
  `SELECT to_timestamp(hlc_wall / 1000.0)::text AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = $3`, [p.ws, note, field]);
const touch = (p: Peer, note: string, at = "now()") => onNode(p.node, () => writeAsOwner(p, `UPDATE content_nodes SET updated_at = ${at} WHERE id = $1 AND workspace_id = $2`, [note, p.ws]));
const noteOf = async (p: Peer, title: string) => onNode(p.node, async () => (await p.call("POST", "/api/nodes", { title, markdown: "", space_id: p.space })).id as string);
const retitle = (p: Peer, note: string, title: string) => onNode(p.node, () => p.call("PATCH", `/api/nodes/${note}`, { title }));

describe.skipIf(!isTestDatabase())("a note's touch is a unit (migration 295, issue #2554): both nodes hold the same updated_at", () => {
  registerStandInFunction();

  it("W: a board's cards moved (services/boardWrites.ts): the board note's time is the statement's on B and on A", async () => {
    const [a, b] = await pair();
    const board = await onNode(b.node, async () => (await b.call("POST", "/api/canvases", { title: "A board", space_id: b.space })).id as string);
    const card = await noteOf(b, "A card");
    await exchange(b, a);
    const before = await timeOf(b, board);
    await later();
    await onNode(b.node, () => b.call("PATCH", `/api/boards/${board}`, { cards: { upsert: [{ nodeId: card, x: 10, y: 20, width: 200, height: 100 }] } }));
    expect(await timeOf(b, board)).not.toBe(before);
    expect(await touchedOf(b, board), "the unit holds what the statement wrote").toBe(await timeOf(b, board));
    expect(await fieldsStamped(b, board)).toContain("touched");
    expect((await exchange(b, a)).rejected).toEqual([]);
    expect(await timeOf(a, board)).toBe(await timeOf(b, board));
    await expectSame(a, b, "a board's cards moved");
  }, 300_000);

  it("W: a function reference's settings changed (services/functionRefs.ts touchTag): the tag's time is the statement's on B and on A", async () => {
    const [a, b] = await pair();
    const tag = await onNode(b.node, async () => (await b.call("POST", "/api/tags", { name: "with a feature" })).id as string);
    await onNode(b.node, () => b.call("PUT", `/api/tags/${tag}/functions/review`, { config: { every: 1 } }));
    await exchange(b, a);
    const before = await timeOf(b, tag);
    await later();
    await onNode(b.node, () => b.call("PATCH", `/api/tags/${tag}/functions/review`, { config: { every: 2 } }));
    expect(await timeOf(b, tag)).not.toBe(before);
    expect(await touchedOf(b, tag)).toBe(await timeOf(b, tag));
    expect((await exchange(b, a)).rejected).toEqual([]);
    expect(await timeOf(a, tag)).toBe(await timeOf(b, tag));
    await expectSame(a, b, "a function reference changed");
  }, 300_000);

  it("W: a unit's column written with the value it had, with updated_at moved (services/tasksStore.ts, tagIdentity.ts…): a touch, the same on both", async () => {
    const [a, b] = await pair();
    const note = await noteOf(b, "Same title");
    await exchange(b, a);
    await later();
    await onNode(b.node, () => writeAsOwner(b, `UPDATE content_nodes SET title = title, presentation = presentation, updated_at = now() WHERE id = $1`, [note]));
    expect(await fieldsStamped(b, note), "no unit changed: only the touch").toEqual(["touched"]);
    expect((await exchange(b, a)).rejected).toEqual([]);
    expect(await timeOf(a, note)).toBe(await timeOf(b, note));
    await expectSame(a, b, "a unit written as it was");
  }, 300_000);

  it("W: an explicit earlier time (services/backupRestore.ts stampTimes) on a note with newer edits: B keeps that time, as on main, and A holds it too", async () => {
    const [a, b] = await pair();
    const note = await noteOf(b, "Restored");
    await retitle(b, note, "Restored, edited");
    await exchange(b, a);
    await later();
    await touch(b, note, "'2024-05-06 07:08:09.123456+00'::timestamptz");
    expect(await timeOf(b, note), "the backup's time, not the clock").toBe(await one<string>(b, `SELECT '2024-05-06 07:08:09.123456+00'::timestamptz::text AS v`, []));
    expect((await exchange(b, a)).rejected).toEqual([]);
    expect(await timeOf(a, note)).toBe(await timeOf(b, note));
    await expectSame(a, b, "an explicit time");
  }, 300_000);

  it("S: single server: a counting edit leaves no touch and the stamp's clock; a touch in the creating transaction writes nothing; the same explicit time twice moves it 1 µs", async () => {
    const [, b] = await pair();
    const note = await noteOf(b, "Edited");
    await later();
    await retitle(b, note, "Edited again");
    expect(await fieldsStamped(b, note), "a title edit (its slug follows): no touch").toEqual(["slug", "title"]);
    expect(await timeOf(b, note), "the stamp's clock, as before").toBe(await stampTime(b, note, "title"));
    // made and touched in one transaction: the creation carries the column, no stamp of a touch
    const made = "0193a0b0-0000-7000-8000-00000000e280";
    await onNode(b.node, () => withTransaction(() => withEventTransaction(b.ws, async () => {
      await stampTransaction(b.ws, b.owner.id, { system: false, notAPerson: false });
      await q(`INSERT INTO content_nodes (id, workspace_id, title, markdown, space_id, source_type, node_type, slug) VALUES ($1, $2, 'Made', '', $3, 'manual', 'content', 'made-e280')`, [made, b.ws, b.space]);
      await q(`UPDATE content_nodes SET updated_at = now() WHERE id = $1`, [made]);
    })));
    expect(await fieldsStamped(b, made), "made and touched in one transaction: nothing but the creation").toEqual([]);
    await touch(b, made);
    expect(await fieldsStamped(b, made), "a later transaction's touch is a touch").toEqual(["touched"]);
    // an explicit time equal to what `touched` holds, after a newer edit: a microsecond later, so the stamp exists and every node holds the same
    const at = "'2024-01-02 03:04:05.000001+00'::timestamptz";
    await touch(b, note, at);
    await later();
    await retitle(b, note, "Edited a third time");
    await touch(b, note, at);
    expect(await timeOf(b, note)).toBe(await one<string>(b, `SELECT (${at} + interval '1 microsecond')::text AS v`, []));
  }, 300_000);

  for (const order of ["A's first", "B's first"] as const) {
    it(`C: A and B each touch the note before they exchange (${order} arrives first): the later touch on both, the earlier kept beside it as no conflict`, async () => {
      const [a, b] = await pair();
      const note = await noteOf(b, "Touched twice");
      await exchange(b, a);
      await touch(b, note);
      await later();
      await touch(a, note); // the later one
      const expected = await touchedOf(a, note);
      const [first, second] = order === "A's first" ? [[a, b], [b, a]] as const : [[b, a], [a, b]] as const;
      expect((await exchange(first[0], first[1])).rejected).toEqual([]);
      expect((await exchange(second[0], second[1])).rejected).toEqual([]);
      for (const p of [a, b]) {
        expect(await timeOf(p, note), `${p.name}'s time`).toBe(expected);
        // the earlier touch is kept beside the winner (unit.ts keptHeads: a permanent delete that did not hold it lists it as the note's rescue, issue #2633),
        // never shown and no conflict
        expect(await touchHeads(p, note), `${p.name} keeps the earlier touch beside the winner`).toBe("1");
        expect(await onNode(p.node, () => conflictedNotes(p.ws, [note])), `${p.name}: no conflict a person is asked about`).toEqual(new Map());
      }
      // nothing waits on a conflict: the next touch on either is taken
      await later();
      await touch(b, note);
      expect((await exchange(b, a)).rejected).toEqual([]);
      expect(await timeOf(a, note)).toBe(await timeOf(b, note));
      await expectSame(a, b, `two touches, ${order}`);
    }, 300_000);
  }

  it("C, negative control: under \"keep every head\" (the table's default) the same two touches are a conflict a person would be asked about", async () => {
    const src = UNIT_SOURCES.find((s) => s.label === "content_nodes")! as { conflicts?: unknown };
    const rule = src.conflicts;
    src.conflicts = undefined;
    try {
      const [a, b] = await pair();
      const note = await noteOf(b, "Touched twice, kept");
      await exchange(b, a);
      await touch(b, note);
      await later();
      await touch(a, note);
      await exchange(a, b); await exchange(b, a);
      expect([await touchHeads(a, note), await touchHeads(b, note)], "the loser is kept as a head on both").not.toEqual(["0", "0"]);
      for (const p of [a, b]) expect((await onNode(p.node, () => conflictedNotes(p.ws, [note]))).has(note), `${p.name}: a conflict a person is asked about`).toBe(true);
      // the nodes close under the same setting (the ending of the exchange runs when the last of them closes)
      for (const n of nodes.splice(0)) await n.close();
    } finally {
      src.conflicts = rule;
    }
  }, 300_000);

  for (const newer of ["the title", "the touch"] as const) {
    for (const order of ["A's first", "B's first"] as const) {
      it(`C: B touches and A edits the title before they exchange, ${newer} newer (${order} arrives first): the newer write gives the time on both`, async () => {
        const [a, b] = await pair();
        const note = await noteOf(b, "Touch and title");
        await exchange(b, a);
        if (newer === "the title") { await touch(b, note); await later(); await retitle(a, note, "A's title"); }
        else { await retitle(a, note, "A's title"); await later(); await touch(b, note); }
        const expected = newer === "the title" ? await stampTime(a, note, "title") : await touchedOf(b, note);
        const [first, second] = order === "A's first" ? [[a, b], [b, a]] as const : [[b, a], [a, b]] as const;
        expect((await exchange(first[0], first[1])).rejected).toEqual([]);
        expect((await exchange(second[0], second[1])).rejected).toEqual([]);
        expect([await timeOf(a, note), await timeOf(b, note)]).toEqual([expected, expected]);
        await expectSame(a, b, `a touch and a title, ${newer} newer, ${order}`);
      }, 300_000);
    }
  }

  for (const order of ["forward", "backward"] as const) {
    it(`3: B touches, C edits the title, A touches last, exchanged ${order}: the same time on the three, A's touch`, async () => {
      const [a, b, c] = await threePeers(nodes);
      const note = await noteOf(a, "Three ways");
      for (const p of [b, c]) await exchange(a, p);
      await touch(b, note); await later();
      await retitle(c, note, "C's title"); await later();
      await touch(a, note);
      const expected = await touchedOf(a, note);
      const pairs = order === "forward" ? [[b, a], [c, a], [a, b], [a, c], [b, c], [c, b]] as const : [[c, b], [b, c], [a, c], [a, b], [c, a], [b, a]] as const;
      for (const [x, y] of pairs) expect((await exchange(x, y)).rejected, `${x.name} → ${y.name}`).toEqual([]);
      for (const [x, y] of pairs) await exchange(x, y); // a second round brings what went round the other way
      expect([await timeOf(a, note), await timeOf(b, note), await timeOf(c, note)]).toEqual([expected, expected, expected]);
      await expectSame(a, b, `three nodes ${order}, A and B`);
      await expectSame(a, c, `three nodes ${order}, A and C`);
    }, 300_000);
  }
});
