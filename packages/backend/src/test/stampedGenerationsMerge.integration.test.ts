// Two fixed cases of the permanent-delete redesign's batch 3 on real databases (migration 262; the owner's Q10, point 2; §6.5 guard 1), each with its control:
//   - a link (`node_edges`) carries both ends' generations: one end deleted for good and made again under its id, the old link shows on no node (it does not join the
//     note that happens to have the same id); a link made on the new end after that travels as any link;
//   - the same with the link's SOURCE deleted for good and made again;
//   - taking a bundle writes nothing of this node's own: its sequence number does not move and no stamp of its own origin appears, also when the bundle deletes a
//     note for good and makes it again over rows this node held on it (what the holder's re-send did before, and what a cascade writing tombstones would do);
//   - a tag made again under its id does NOT get back the child tag another node made under its first generation (the owner's rule of 2026-12-09, issue #2547,
//     migration 297: the child's parent named the generation that ended), and the values that child governs are not typed by the new tag's fields;
//   - writes of the earlier generation the deleter had not seen (the owner's Q1) are REPORTED on the rescue list of the node that takes them and KEPT, values and
//     all, on every node alike (the same rule as a note gone for good; migrations 264 and 273): B's title on the first generation of a note A deleted for good and
//     made again, and B's card on it (a row that hangs on that generation: the note's rescue too). Control: a write the delete had held is neither reported nor kept.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { setReceivedDerivation } from "../spine/receivedDerivation.js";
import { exchange, nodeIdOf, threePeers, purgeAsOwner, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "a1a1a1a1-0000-4a1a-8a1a-a1a1a1a1a1a1";
const Y = "b2b2b2b2-0000-4b2b-8b2b-b2b2b2b2b2b2";
const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
const linked = (p: Peer) => onNode(p.node, async () => (await q(`SELECT 1 FROM node_edges WHERE source_node_id = $1 AND target_node_id = $2 AND edge_type = 'related'`, [X, Y])).rows.length);
const link = (p: Peer) => onNode(p.node, () => writeAsOwner(p, `INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin) VALUES ($1, $2, $3, 'related', 'active', 'manual')`, [p.ws, X, Y]));
/** What this node has written itself: the next number of its clock, and which of its own write numbers its stamps and heads carry (a write kept again, values
 *  and all, as a note's rescue is the same write: migration 273; a new write of its own would be a number it did not carry before). */
const ownWrites = (p: Peer) => onNode(p.node, async () => {
  const me = await nodeIdOf(p);
  const r = (await q<{ next: string; stamps: string }>(
    `SELECT (SELECT next_seq::text FROM sync_clock WHERE workspace_id = $1) AS next,
            (SELECT string_agg(DISTINCT seq::text, ',' ORDER BY seq::text) FROM (SELECT seq FROM sync_stamps WHERE workspace_id = $1 AND origin = $2
              UNION SELECT seq FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2) x) AS stamps`, [p.ws, me])).rows[0]!;
  return { next: r.next, stamps: r.stamps };
});

describe.skipIf(!isTestDatabase())("generations at the database: a link's two ends, and a merge that writes nothing of its own", () => {
  it("a link whose target is deleted for good and made again under its id shows on no node; control: a link made on the new target travels", async () => {
    const [a, b] = await threePeers(open);
    await onNode(a!.node, async () => {
      await a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space });
      await a!.call("POST", "/api/nodes", { id: Y, title: "Y", markdown: "y", space_id: a!.space });
    });
    await exchange(a!, b!);
    await link(b!); // B links X to the first Y
    await purge(a!, Y);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: Y, title: "Y again", markdown: "again", space_id: a!.space }));
    for (let r = 0; r < 3; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await linked(a!), "A: the link to the first Y does not join the second").toBe(0);
    expect(await linked(b!), "B: its own link went with the first Y").toBe(0);
    // control: a link made after the second Y is everywhere
    await link(b!);
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await linked(a!), "A: the link to the second Y").toBe(1);
    expect(await linked(b!)).toBe(1);
    const gens = (p: Peer) => onNode(p.node, async () => (await q<{ g: number; o: number }>(
      `SELECT gen AS g, gen_other AS o FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_edges' AND row_key = $2 AND field = '*'`, [p.ws, `${X}/${Y}/related`])).rows);
    expect(await gens(a!), "the link carries X's generation and the second Y's").toEqual([{ g: 1, o: 2 }]);
    expect(await gens(b!)).toEqual(await gens(a!));
  }, 600_000);

  // The owner's Q1: B, offline, retitles the first X; A deletes X for good and makes it again. B's title is of the first
  // generation and A's delete had not held it: it shows on neither node, and A, taking it, reports it as the rescue of the first generation (and keeps it, as B
  // does: below). Control: A's first title, which its delete had held, is not reported.
  it("an earlier generation's write the delete had not held is reported as its rescue and shown on neither node; one it held is not reported", async () => {
    const [a, b] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space }));
    await onNode(a!.node, () => a!.call("PATCH", `/api/nodes/${X}`, { title: "A's first title" }));
    await exchange(a!, b!);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${X}`, { title: "B's offline title" }));
    await purge(a!, X);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "again", space_id: a!.space }));
    const report = await exchange(b!, a!);
    const rescued = report.rescued.filter((r) => r.row === X).flatMap((r) => r.writes).filter((w) => w.field === "title").map((w) => w.cell.value);
    expect(rescued, "A reports B's title as the first generation's rescue, not its own first title").toEqual(["B's offline title"]);
    for (let r = 0; r < 3; r++) { await exchange(a!, b!); await exchange(b!, a!); }
    for (const p of [a!, b!]) {
      const shown = await onNode(p.node, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [X])).rows[0]?.t);
      expect(shown, `${p.name}: the second generation's title`).toBe("X again");
    }
  }, 600_000);

  it("taking a bundle that deletes a note for good and makes it again, over rows this node held on it, writes nothing of this node's own", async () => {
    const [a, b] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space }));
    await exchange(a!, b!);
    await onNode(b!.node, async () => {
      await b!.call("PUT", `/api/nodes/${X}/attributes/status`, { value: "B's" });
      await writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [X, b!.ws]);
    });
    await purge(a!, X);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "again", space_id: a!.space }));
    const before = await ownWrites(b!);
    const report = await exchange(a!, b!);
    expect(report.rejected).toEqual([]);
    expect(report.removed + report.created, "control: the bundle did remove and make rows on B").toBeGreaterThan(0);
    expect(await ownWrites(b!), "B's own number and stamps are as they were").toEqual(before);
    // and the other way: A taking B's rows of the first generation writes nothing of A's own either
    const beforeA = await ownWrites(a!);
    await exchange(b!, a!);
    expect(await ownWrites(a!)).toEqual(beforeA);
    // control: the measure sees a write of B's own (a person's edit moves the number and adds a stamp of B's origin)
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${X}`, { title: "B writes" }));
    expect(await ownWrites(b!), "control: B's own write is seen").not.toEqual(before);
  }, 600_000);

  it("a link whose SOURCE is deleted for good and made again under its id shows on no node; control: a link made from the new source travels", async () => {
    const [a, b] = await threePeers(open);
    await onNode(a!.node, async () => {
      await a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space });
      await a!.call("POST", "/api/nodes", { id: Y, title: "Y", markdown: "y", space_id: a!.space });
    });
    await exchange(a!, b!);
    await link(b!); // B links the first X to Y
    await purge(a!, X);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "again", space_id: a!.space }));
    for (let r = 0; r < 3; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await linked(a!), "A: the link from the first X does not leave the second").toBe(0);
    expect(await linked(b!), "B: its own link went with the first X").toBe(0);
    await link(b!);
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await linked(a!), "control: A has the link from the second X").toBe(1);
    expect(await linked(b!)).toBe(1);
    const gens = (p: Peer) => onNode(p.node, async () => (await q<{ g: number; o: number }>(
      `SELECT gen AS g, gen_other AS o FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_edges' AND row_key = $2 AND field = '*'`, [p.ws, `${X}/${Y}/related`])).rows);
    expect(await gens(a!), "the link carries the second X's generation and Y's").toEqual([{ g: 2, o: 1 }]);
    expect(await gens(b!)).toEqual(await gens(a!));
  }, 600_000);

  // Migration 297 (issue #2547): the child tag's written parent keeps X's id, and the generation of X it named ended, so it shows none on every node, also once X
  // is made again; which fields govern N is decided through the parent it shows (attributeChange.ts retypeGoverned walks the heirs of the X made again: Y is none).
  it("a tag made again under its id does not get back the child tag B made under the first one, and what that child governs on B keeps its type", async () => {
    const [a, b] = await threePeers(open);
    const N = "c3c3c3c3-0000-4c3c-8c3c-c3c3c3c3c3c3";
    await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: "probe parent", id: X }));
    await exchange(a!, b!);
    // B, offline: a child tag under X, a note with it, and a value no stamp watches (`derived`: this node types it itself when what governs it changes)
    await onNode(b!.node, async () => {
      await b!.call("POST", "/api/tags", { name: "probe child", id: Y, parent_id: X });
      await b!.call("POST", "/api/nodes", { id: N, title: "N", markdown: "n", space_id: b!.space, tag_ids: [Y] });
      await withTransaction(() => q(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, is_inheritable, source) VALUES ($1, $2, 'pages', '320', 'number', false, 'derived')`, [b!.ws, N]));
    });
    // This app never deletes a tag for good (services/nodeTrash.ts purgeTarget: not_purgeable), but B takes what any node sends: A deletes the row as a node that
    // does would (one stamped delete: the tombstone that ends X's first generation), then makes X again under its id with a field
    await onNode(a!.node, () => purgeAsOwner(a!, [X]));
    await onNode(a!.node, async () => {
      await a!.call("POST", "/api/tags", { name: "probe parent", id: X });
      await a!.call("PATCH", `/api/tags/${X}/schema`, { fields: [{ name: "pages", type: "text" }] });
    });
    const report = await exchange(a!, b!);
    expect(report.rejected).toEqual([]);
    const onB = await onNode(b!.node, async () => ({
      parent: (await q<{ p: string | null }>(`SELECT parent_id::text AS p FROM content_nodes WHERE id = $1`, [Y])).rows[0]?.p,
      type: (await q<{ t: string }>(`SELECT value_type AS t FROM node_attributes WHERE node_id = $1 AND key = 'pages'`, [N])).rows[0]?.t,
    }));
    expect(onB, "B: the child tag is at the top, and N's value keeps its type (the new X governs nothing under it)").toEqual({ parent: null, type: "number" });
    // the other way, A takes B's child tag and its note; every node ends with the child at the top, its written parent X on both
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    for (const p of [a!, b!]) {
      expect(await onNode(p.node, async () => (await q<{ p: string | null }>(`SELECT parent_id::text AS p FROM content_nodes WHERE id = $1`, [Y])).rows[0]?.p), p.name).toBe(null);
      expect(await onNode(p.node, async () => (await q<{ w: string | null }>(`SELECT written_parent_id::text AS w FROM content_nodes WHERE id = $1`, [Y])).rows[0]?.w), p.name).toBe(X);
    }
  }, 600_000);

  /** What a node stores of generation 1 of X and of what hung on it: every write of an earlier generation, on a stamp row (its kept value) or a head, with its
   *  value, as (label, field, origin, value). */
  const keptEarlier = (p: Peer) => onNode(p.node, async () => (await q<{ t: string; f: string; o: string; v: string | null }>(
    `SELECT h.table_name AS t, h.field AS f, h.origin AS o, h.value AS v FROM sync_stamp_heads h
      WHERE h.workspace_id = $1 AND h.gen = 1 AND h.field <> '*' AND NOT h.deleted AND (h.row_key = $2 OR h.row_key LIKE $2 || '/%' OR h.table_name = 'node_positions')
     UNION ALL SELECT s.table_name, s.field, s.origin, s.kept_value ->> 'text' FROM sync_stamps s
      WHERE s.workspace_id = $1 AND s.gen = 1 AND s.field <> '*' AND NOT s.deleted AND (s.row_key = $2 OR s.row_key LIKE $2 || '/%' OR s.table_name = 'node_positions')
      ORDER BY 1, 2, 3, 4`, [p.ws, X])).rows);

  // The same from B's side, with a card: B, taking A's note made again, lists its own title of the first generation as the rescue, and both nodes keep the
  // same of that generation, the card's fields included (batch 3b kept nothing and measured A and B apart when one held it: 6 stamps and heads against 2).
  // Control: a delete that had seen B's writes ends them, and nothing is listed or kept.
  it("writes of the first generation the deleter had not seen: shown on neither node, the note's kept with their values on both alike, B's title on B's rescue list, B's card kept with them; control: a delete that had seen them ends them", async () => {
    for (const seenFirst of [false, true]) {
      const [a, b] = await threePeers(open);
      await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space }));
      await exchange(a!, b!);
      // B, offline: a new title and a card on X's board
      await onNode(b!.node, async () => {
        await b!.call("PATCH", `/api/nodes/${X}`, { title: "B's title, offline" });
        await writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [X, b!.ws]);
      });
      if (seenFirst) await exchange(b!, a!); // the control: A holds B's writes when it deletes
      await purge(a!, X);
      await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "again", space_id: a!.space }));
      const first = await exchange(a!, b!);
      expect(first.rejected).toEqual([]);
      for (let r = 0; r < 3; r++) { await exchange(b!, a!); await exchange(a!, b!); }
      for (const p of [a!, b!]) {
        const shown = await onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [X])).rows[0]?.title);
        expect(shown, "every node shows the note made again with its own title").toBe("X again");
        expect(await onNode(p.node, async () => (await q(`SELECT 1 FROM node_positions WHERE node_id = $1`, [X])).rows.length), "no card of the first generation is shown").toBe(0);
      }
      const kept = await keptEarlier(a!);
      expect(await keptEarlier(b!), "both nodes store the same").toEqual(kept);
      // B's rename of the first generation (its title and the slug it chose, one write) is that generation's rescue: kept with its values on both nodes, beside
      // the second generation's heads; the card hangs on that generation of the note and is its rescue too (the owner's Q10), its fields kept with their values
      expect(kept.map((k) => `${k.t}.${k.f}: ${k.v}`), seenFirst ? "control: the delete had held them, nothing is kept" : "the rescue of the first generation, on both nodes")
        .toEqual(seenFirst ? [] : ["content_nodes.slug: bs-title-offline", "content_nodes.title: B's title, offline",
          `node_positions.look: {"color": null, "width": null, "folded": false, "height": null}`, `node_positions.position: {"x": 408, "y": 86}`, "node_positions.sub_canvas: null"]);
      const listed = first.rescued.filter((x) => x.row === X).flatMap((x) => x.writes).filter((w) => w.field === "title").map((w) => w.cell.value);
      if (seenFirst) { expect(listed, "control: the delete had held B's title: not listed").toEqual([]); continue; }
      expect(listed, "B's merge lists its title of the first generation, which A's delete had not held").toEqual(["B's title, offline"]);
    }
  }, 900_000);
});
