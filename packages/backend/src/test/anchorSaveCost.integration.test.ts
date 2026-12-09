// What migration 215 adds to one save (review of PR #1853, point 3): a note with N anchors and a body of S KB, one character typed at its start (every anchor moves), on a
// node with the triggers of 215 and on a node where they are dropped (the write path of main before 215: same code, no anchor or paragraph stamps, no hash guard).
// Rows the database read and wrote (pg_stat_user_tables) are asserted; time is printed, never asserted (a shared machine stretches it).
// All the anchors' places of a note are one unit (note_anchor_places, round 2 of the review, point 2): a save writes that one row and its one stamp, so the rows written
// above main's do not grow with the number of anchors; the bound below is the same constant for 50 and 200 anchors. Measured 2026-11-17 (PR description).
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { awaitCountsOfEveryConnection } from "./helpers/statisticsOfEveryConnection.js";
import { buildSourceWorld, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom } from "./helpers/stampedWorld.js";
import { seedQ } from "./helpers/seedQ.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const WORDS = "the of and to in is was for on with as by at from that this which be are have it an or not but".split(" ");
const para = (i: number) => `Paragraph ${i}: ` + Array.from({ length: 14 }, (_, k) => WORDS[(i * 7 + k * 3) % WORDS.length]).join(" ") + ` number ${i} {sized}`;
const TRIGGERS_215 = ["block_anchors_sync_stamp_insert", "block_anchors_sync_stamp_update", "block_anchors_sync_stamp_rekey_gone", "block_anchors_sync_stamp_rekey_made",
  "block_anchors_go_with_note", "block_anchors_made_afresh", "block_anchors_in_notes_workspace_insert", "block_anchors_in_notes_workspace_update",
  "block_anchors_hash_is_body_insert", "block_anchors_hash_is_body_update", "block_anchors_unit_follows_insert", "block_anchors_unit_follows_update", "block_anchors_unit_follows_delete"];
const NODE_TRIGGERS_215 = ["block_nodes_sync_stamp_insert", "block_nodes_sync_stamp_update", "block_nodes_go_with_note", "block_nodes_made_afresh",
  "block_nodes_in_notes_workspace_insert", "block_nodes_in_notes_workspace_update"];

/** Rows read and written so far in this database, once every connection's counts are in (helpers/statisticsOfEveryConnection.ts: the work a save leaves after its
 *  commit is awaited, then every connection sends its counts). Review of PR #1853, round 3 point 5 (a save counted short by a whole save under a parallel batch) and
 *  round 4 point 5 (no waiting on the clock). */
async function stats(): Promise<{ read: number; written: number }> {
  await awaitCountsOfEveryConnection();
  const r = (await q<{ r: string; w: string }>(`SELECT (sum(seq_tup_read) + sum(COALESCE(idx_tup_fetch, 0)))::text AS r, (sum(n_tup_ins) + sum(n_tup_upd) + sum(n_tup_del))::text AS w FROM pg_stat_user_tables`)).rows[0]!;
  return { read: Number(r.r), written: Number(r.w) };
}
/** Rows written above main's by one save, for any number of anchors: the unit row and its stamp row, with room for the statistics' own noise. */
const WRITTEN_MORE = 6;
type Cost = { anchors: number; ms: number; read: number; written: number };
async function saveCost(n: number, kb: number, without215: boolean): Promise<Cost> {
  const node = await openNode(without215 ? "main" : "branch");
  open.push(node);
  const world = await buildSourceWorld(node);
  const a = peerOf("A", node, world);
  return onNode(node, async () => {
    if (without215) for (const [t, table] of [...TRIGGERS_215.map((x) => [x, "block_anchors"]), ...NODE_TRIGGERS_215.map((x) => [x, "block_nodes"])]) await q(`DROP TRIGGER IF EXISTS ${t} ON ${table}`);
    const head = Array.from({ length: n }, (_, i) => para(i)).join("\n\n");
    const note = (await a.call("POST", "/api/nodes", { title: `S ${n} ${kb}`, markdown: head, space_id: a.space })).id as string;
    let body = head + "\n\n" + Array.from({ length: Math.max(0, Math.ceil((kb * 1024 - head.length) / 80)) }, (_, i) => `Filler line ${i} with some words to make the body long enough here.`).join("\n\n");
    await a.call("PATCH", `/api/nodes/${note}`, { markdown: body });
    const anchors = Number((await q<{ c: string }>(`SELECT count(*)::text AS c FROM block_anchors WHERE note_id = $1`, [note])).rows[0]!.c);
    // current statistics, as autovacuum keeps them on a server: in a database just made, a plan is chance (an autovacuum in the middle of the run flipped one, in a
    // run of the whole batch on real Postgres: 11,757 rows read instead of 766 for the same save; alone, five runs of 766)
    await q(`ANALYZE`);
    const ms: number[] = []; let read = 0, written = 0;
    for (let k = 0; k < 7; k++) {
      body = (k % 2 ? "X" : "Y") + body.slice(1);
      const s0 = await stats(); const t = performance.now();
      await a.call("PATCH", `/api/nodes/${note}`, { markdown: body });
      const dt = performance.now() - t; const s1 = await stats();
      if (k >= 2) { ms.push(dt); read += s1.read - s0.read; written += s1.written - s0.written; }
    }
    ms.sort((x, y) => x - y);
    return { anchors, ms: Math.round(ms[2]!), read: Math.round(read / 5), written: Math.round(written / 5) };
  });
}

describe.skipIf(!isTestDb)("what migration 215 adds to a save of a note with anchors", () => {
  for (const [n, kb] of [[200, 20], [50, 200]] as const) {
    it(`${n} anchors, ${kb} KB, one character typed: rows read at most 1.5 times, rows written a constant more whatever the anchor count (time printed)`, async () => {
      const before = await saveCost(n, kb, true), after = await saveCost(n, kb, false);
      console.log(`[anchor save cost] ${n} anchors, ${kb} KB: without 215 ${JSON.stringify(before)}; with 215 ${JSON.stringify(after)}`);
      expect(after.anchors).toBe(n);
      // the measurement counted the save at all: before 215 a save already writes every anchor's row (a count of nothing passes every bound below)
      expect(before.written).toBeGreaterThanOrEqual(n);
      expect(after.read / before.read).toBeLessThanOrEqual(1.5);
      // the note's one anchors unit and its stamp, the body's paragraph rows' stamps that changed (none here: typing does not move a paragraph's id), nothing per anchor
      expect(after.written - before.written).toBeLessThanOrEqual(WRITTEN_MORE);
    }, 600_000);
  }
});

// Round 10, point 1: a bundle that brings notes with a parent reads a few rows per note it brings, never a whole table. (Migration 265 took away the triggers that
// kept an emptied id, and the cost check of a person's emptying with them: no column a unit writes is emptied by the database any more.) On a node that holds BULK
// more notes, so a read of the whole notes table shows as BULK rows per look-up; on the small test world a table fits in one page and a scan costs no more.
const BULK = 3000;
const bulkNotes = (ws: string, space: string) => seedQ(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id)
  SELECT gen_random_uuid(), $1, 'manual', 'content', 'bulk ' || g, 'keep-bulk-' || g, '', $2 FROM generate_series(1, $3::int) g`, [ws, space, BULK]);
describe.skipIf(!isTestDb)("a bundle of notes with a parent costs a look-up per note, not a table", () => {
  async function bundleOfParented(n: number): Promise<number> {
    const [na, nb] = [await openNode(`pa${n}`), await openNode(`pb${n}`)];
    open.push(na, nb);
    const world = await buildSourceWorld(na);
    const a = peerOf("A", na, world);
    const cap = await capture(na, world, 12_000);
    await fillFrom(nb, world, cap);
    const b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    await onNode(na, async () => {
      const root = (await a.call("POST", "/api/nodes", { title: "Root", markdown: "", space_id: a.space })).id as string;
      for (let i = 0; i < n; i++) await a.call("POST", "/api/nodes", { title: `Child ${i}`, markdown: "", space_id: a.space, parent_id: root });
    });
    await onNode(nb, async () => { await bulkNotes(b.ws, b.space); await q(`ANALYZE`); });
    const s0 = await onNode(nb, () => stats());
    await exchange(a, b);
    return (await onNode(nb, () => stats())).read - s0.read;
  }
  it("a bundle of notes with a parent reads a few rows per note it brings, not the notes table", async () => {
    const small = await bundleOfParented(50), large = await bundleOfParented(200);
    const perNote = (large - small) / 150;
    console.log(`[emptied id cost] a bundle of notes with a parent: 50 notes read ${small}, 200 notes read ${large}, ${perNote.toFixed(1)} per note more (${BULK} notes held)`);
    expect(perNote).toBeLessThanOrEqual(BULK / 10);
  }, 900_000);
});

