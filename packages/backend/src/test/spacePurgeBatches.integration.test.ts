// Deleting a space with 「一起永久刪除」 in batches (services/spaces.ts deleteSpace, services/nodeTrash.ts purgeSpaceDeletedBatch; transport proposal
// own-node-transport-2026-11-22.md, the list before §6, item 6, the local end):
//   - the batches never split a group (purgeGroups: a deleted subtree, the notes the trash keeps with one of them);
//   - the process killed after ANY batch, the same delete sent again finishes it, bit-identical to the same delete never killed (rows, stamps, heads, its clock, its
//     structure log, its events: all but the count in SPACE_DELETED, see ownOf), and with the same rows, and stamps but for their clocks, as one transaction;
//   - between two batches the event lock is free: a save in another space goes through;
//   - 2,000 deleted notes of 20 anchors each (5,000 with SPACE_PURGE_BULK=5000): the longest transaction, one piece against batches (printed; the batches' is
//     asserted under the 15 s statement timeout with room to spare).
// realPostgresAlso: only a real Postgres cancels a statement past the 15 s statement_timeout, so only there does one piece fail as the batches must not.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { deleteSpace } from "../services/spaces.js";
import { purgeGroups } from "../services/purgeGroups.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, openNode } from "./helpers/stampedWorld.js";
import { expectSame, peerOf, peerStateOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { compareDigests } from "../spine/snapshotSql.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

class Killed extends Error {}

describe("purgeGroups: the batches of a space's permanent delete", () => {
  it("never splits a group, keeps the order the notes go in, and packs whole groups up to the limit (a larger group alone)", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    // a ← c ← f (a subtree), d kept in the trash with b, h names a note outside the batch's ids
    const ties = [["c", "a"], ["f", "c"], ["d", "b"], ["h", "zz"]] as const;
    expect(purgeGroups(ids, ties, 3)).toEqual([["a", "c", "f"], ["b", "d", "e"], ["g", "h"]]);
    expect(purgeGroups(ids, ties, 2)).toEqual([["a", "c", "f"], ["b", "d"], ["e", "g"], ["h"]]);
    expect(purgeGroups(ids, ties, 100)).toEqual([ids]);
    expect(purgeGroups(ids, [], 1)).toEqual(ids.map((id) => [id]));
    // a group joined from its far end (f, then a) keeps its first note as its place
    expect(purgeGroups(["x", "a", "y", "f"], [["f", "y"], ["y", "a"]], 1)).toEqual([["x"], ["a", "y", "f"]]);
    expect(purgeGroups([], [], 5)).toEqual([]);
  });
});

/** `Date.now()` stands still while `fn` runs: the stamps of two runs that are compared take the same wall clock. */
async function withNowAt<T>(at: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => at;
  try { return await fn(); } finally { Date.now = real; }
}

/** What this node keeps of its own and a purge writes: its clock, its structure log, and its events (what each says, in order; ids and times are its own). The one
 *  difference a kill leaves, left out here: SPACE_DELETED's `purged` counts the notes the delete that finished purged (each batch before has its NODES_PURGED). */
async function ownOf(p: Peer) {
  return onNode(p.node, async () => ({
    clock: (await q(`SELECT next_seq::text, hlc_wall::text, hlc_counter FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows,
    log: (await q(`SELECT row_key, field, old_value, new_value, origin, seq::text, hlc_wall::text, hlc_counter FROM structure_log WHERE workspace_id = $1 ORDER BY row_key, id`, [p.ws])).rows,
    events: (await q(`SELECT event_type, target_type, target_id, CASE WHEN event_type = 'SPACE_DELETED' THEN payload - 'purged' ELSE payload END AS payload, tx_meta->>'ui_context' AS ui
                         FROM domain_events WHERE workspace_id = $1 ORDER BY id`, [p.ws])).rows,
    notes: (await q(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 ORDER BY id`, [p.ws])).rows,
  }));
}

/** A node with a shared space of deleted notes: two subtrees (one three deep) deleted with their top note (one delete, its trash groups), and singles; some
 *  with tags, attributes and paragraphs. Returns the node, its peer and the ids the delete preview showed. */
async function spaceOfDeletedNotes(): Promise<{ base: RealNode; p: Peer; space: string; shown: string[] }> {
  const base = await openNode("base");
  open.push(base);
  const world = await buildSourceWorld(base);
  const p = peerOf("P", base, world);
  return onNode(base, async () => {
    const space = await makeSpace(world.ws, `Batches ${randomUUID().slice(0, 6)}`, [{ id: world.owner.id, permission: "edit" }]);
    const note = async (title: string, extra: Record<string, unknown> = {}) =>
      (await world.call("POST", "/api/nodes", { id: randomUUID(), title, markdown: `# ${title}\n\nfirst paragraph\n\nsecond paragraph`, space_id: space, ...extra })).id as string;
    const top = await note("Top");
    const mid = await note("Mid", { parent_id: top });
    await note("Leaf", { parent_id: mid });
    await note("Leaf two", { parent_id: mid });
    const other = await note("Other top");
    await note("Other child", { parent_id: other });
    const singles: string[] = [];
    for (let i = 0; i < 7; i++) singles.push(await note(`Single ${i}`));
    const tag = (await world.call("POST", "/api/tags", { name: `batch-tag-${randomUUID().slice(0, 6)}` })).id as string;
    await world.call("PUT", `/api/nodes/${singles[2]}/tags/${tag}`);
    await world.call("PUT", `/api/nodes/${mid}/attributes/owner`, { value: "me" });
    // deleted in an order that puts the subtrees between the singles
    for (const id of [singles[0]!, top, singles[1]!, singles[2]!, other, ...singles.slice(3)]) {
      const r = await world.call("DELETE", `/api/nodes/${id}`);
      expect(r).toBeTruthy();
    }
    const shown = (await world.call("GET", `/api/spaces/${space}/delete-preview`)) as { deleted_ids: string[]; deleted_count: number };
    expect(shown.deleted_count).toBe(13);
    return { base, p, space, shown: shown.deleted_ids };
  });
}

/** A live note of the world's own space (buildSourceWorld's root): what the save between two batches writes. */
async function firstNoteOf(p: Peer): Promise<string> {
  return (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND title = 'Root' AND deleted_at IS NULL`, [p.ws, p.space])).rows[0]!.id;
}

async function copyOf(p: Peer, name: string): Promise<Peer> {
  const node = await RealNode.open(name, p.node!);
  open.push(node);
  return { ...p, name, node };
}

/** Delete the space on `p` in batches of `notes`, the process dying right after batch `killAt` (null: never), then the same delete sent again. Returns batches. */
async function deleteKilled(p: Peer, space: string, shown: string[], notes: number, killAt: number | null): Promise<number> {
  let batches = 0;
  const run = (afterBatch?: (n: number) => Promise<void>) => onNode(p.node, () =>
    deleteSpace(p.owner, p.ws, space, { deletedNotes: "purge", expectedDeletedIds: shown, batchNotes: notes, ...(afterBatch ? { afterBatch } : {}) }));
  const first = await run(async (n) => {
    batches = n;
    if (n === killAt) throw new Killed(`killed after batch ${n}`);
  }).catch((e: unknown) => {
    if (!(e instanceof Killed)) throw e;
    return null;
  });
  if (killAt === null) { expect(first).toMatchObject({ purged: 13 }); return batches + 1; }
  expect(first).toBeNull();
  // what a kill leaves: whole groups gone, so no note left in the trash names a parent that is gone for good (it would stand at the top of the space)
  expect(await onNode(p.node, async () => (await q(
    `SELECT c.id FROM content_nodes c WHERE c.space_id = $1 AND c.written_parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content_nodes t WHERE t.id = c.written_parent_id)`,
    [space])).rows)).toEqual([]);
  await p.node!.restart();
  const second = await run();
  expect(second.purged).toBeGreaterThan(0);
  expect(second.purged).toBeLessThan(13);
  return batches;
}

describe.runIf(isTestDb)("「一起永久刪除」 in batches", () => {
  it("killed after every batch in turn, the same delete again ends bit-identical to never killed, and with the rows of one transaction", async () => {
    const { p, space, shown } = await spaceOfDeletedNotes();
    // migration 303's premise: every JSON key's label held is one sync_json_labels_of knows (a deleted row takes exactly those stamps with it)
    expect(await onNode(p.node, async () => (await q<{ label: string }>(
      `SELECT DISTINCT table_name AS label FROM (SELECT table_name FROM sync_stamps UNION ALL SELECT table_name FROM sync_stamp_heads) s
        WHERE position('.' IN table_name) > 0 AND NOT (table_name = ANY(sync_json_labels_of(sync_row_table(table_name))))`)).rows)).toEqual([]);
    expect(await onNode(p.node, async () => (await q<{ n: string }>(
      `SELECT count(DISTINCT table_name)::text AS n FROM sync_stamps WHERE position('.' IN table_name) > 0`)).rows[0]!.n), "the world holds JSON keys' stamps").not.toBe("0");
    const now = Date.now();
    const whole = await copyOf(p, "whole");
    await withNowAt(now, () => onNode(whole.node, () => deleteSpace(whole.owner, whole.ws, space, { deletedNotes: "purge", expectedDeletedIds: shown, batchNotes: 1_000_000 })));
    const probe = await copyOf(p, "probe");
    const batches = await withNowAt(now, () => deleteKilled(probe, space, shown, 3, null));
    // the subtree of four is one batch of its own, past the limit of 3
    expect(batches).toBeGreaterThanOrEqual(4);
    const purgeEvents = (x: Peer) => onNode(x.node, async () => (await q<{ n: number }>(
      `SELECT (payload->>'count')::int AS n FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODES_PURGED' AND target_id = $2 ORDER BY id`, [x.ws, space])).rows.map((r) => r.n));
    expect(await purgeEvents(whole)).toEqual([13]);
    const counts = await purgeEvents(probe);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(13);
    expect(counts).toContain(4);
    // against one transaction: the same rows, and the same stamps but for their clock (a stamp takes the clock of its transaction: one per batch)
    const [sb, sw] = [await peerStateOf(probe), await peerStateOf(whole)];
    expect(compareDigests(sb.digest, sw.digest).filter((d) => d.what === "rows")).toEqual([]);
    const butClock = (stamps: unknown) => (stamps as Array<Record<string, unknown>>).map(({ seq: _s, hlc_wall: _w, hlc_counter: _c, ...rest }) => JSON.stringify(rest)).sort();
    expect(butClock(sb.stamps)).toEqual(butClock(sw.stamps));
    expect(butClock(sb.heads)).toEqual(butClock(sw.heads));
    for (let k = 1; k < batches; k++) {
      const run = await copyOf(p, `killed-${k}`);
      await withNowAt(now, () => deleteKilled(run, space, shown, 3, k));
      await expectSame(run, probe, `killed after batch ${k} of ${batches}`);
      expect(await ownOf(run), `killed after batch ${k}`).toEqual(await ownOf(probe));
      await run.node!.close();
    }
  }, 600_000);

  it(`${BULK} deleted notes × ${PER} anchors: the longest transaction of the delete, one piece against batches (printed), and a save goes through between two batches`, async () => {
    const { node, p, space } = await bulkSpace();
    const timed = async (on: Peer, batchNotes: number | undefined, between?: (n: number) => Promise<void>) => onNode(on.node, async () => {
      const ends: number[] = [performance.now()];
      let failure: string | null = null;
      const done = await deleteSpace(on.owner, on.ws, space, {
        deletedNotes: "purge", ...(batchNotes ? { batchNotes } : {}),
        afterBatch: async (n) => { ends.push(performance.now()); await between?.(n); ends.push(performance.now()); },
      }).catch((e: unknown) => { failure = (e as { code?: string }).code ?? String(e); return null; });
      ends.push(performance.now());
      // each transaction: from the end of the one before (or of what ran between) to its own end
      const spans: number[] = [];
      for (let i = 1; i < ends.length; i += 2) spans.push(ends[i]! - ends[i - 1]!);
      return { done, failure, transactions: spans.length, longestMs: Math.round(Math.max(...spans)), totalMs: Math.round(ends.at(-1)! - ends[0]!) };
    });
    const whole = await copyOf(p, "bulk-whole");
    const onePiece = await timed(whole, 1_000_000);
    let saved = 0;
    const batched = await timed(p, undefined, async (n) => {
      if (n !== 1) return;
      const root = await firstNoteOf(p);
      expect((await p.call("PATCH", `/api/nodes/${root}`, { title: "saved between two batches" })).title).toBe("saved between two batches");
      saved++;
    });
    console.log(`[space purge batches] ${BULK} notes x ${PER} anchors on ${process.env.ONDEN_DB_DRIVER ?? "postgres"}: one piece ${JSON.stringify(onePiece)}; batches ${JSON.stringify(batched)}`);
    expect(batched.failure).toBeNull();
    expect(batched.done).toEqual({ purged: BULK, moved: 0 });
    expect(saved).toBe(1);
    expect(batched.transactions).toBeGreaterThanOrEqual(BULK / 100);
    // under the statement timeout of a request (15 s, db.ts) with room to spare; one piece is printed, not asserted (on a real Postgres it may be cancelled)
    expect(batched.longestMs).toBeLessThan(5_000);
    expect(await onNode(node, async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM content_nodes WHERE space_id = $1`, [space])).rows[0]!.n))).toBe(0);
  }, 1_800_000);
});

// 2,000 in every run (the seeding is most of the time); the numbers for 5,000 in the README come from SPACE_PURGE_BULK=5000
const BULK = Number(process.env.SPACE_PURGE_BULK ?? 2000), PER = 20;

/** A node with a shared space of BULK deleted notes in subtrees of ten, each note with PER anchors and a paragraph row on each (as anchorBulkCost seeds them). */
async function bulkSpace(): Promise<{ node: RealNode; p: Peer; space: string }> {
  const node = await openNode("bulk");
  open.push(node);
  const world = await buildSourceWorld(node);
  const p = peerOf("bulk", node, world);
  const space = await onNode(node, async () => {
    const space = await makeSpace(world.ws, `Bulk ${randomUUID().slice(0, 6)}`, [{ id: world.owner.id, permission: "edit" }]);
    for (let done = 0; done < BULK; done += 100) {
      await seedQ(`
        WITH notes AS (
          INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
          SELECT $1, 'manual', 'content', 'bulk ' || g, 'bulk-' || g, (SELECT string_agg('Paragraph ' || p || ' of note ' || g || ' with a few words', E'\\n\\n') FROM generate_series(1, $4::int) p), $2
            FROM generate_series($3::int, $3::int + 99) g RETURNING id, markdown)
        , anchors AS (
          INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote)
          SELECT $1, 'b' || substr(md5(n.id::text || p), 1, 11), n.id, 0, 1, encode(sha256(convert_to(n.markdown, 'UTF8')), 'hex'), 'Paragraph ' || p
            FROM notes n CROSS JOIN generate_series(1, $4::int) p RETURNING note_id, anchor_id)
        INSERT INTO block_nodes (workspace_id, note_id, block_ref, kind, anchor_id)
        SELECT $1, note_id, anchor_id, 'paragraph', anchor_id FROM anchors`, [world.ws, space, done, PER]);
      await q(`ANALYZE content_nodes, block_anchors, block_nodes, note_anchor_places, sync_stamps, sync_stamp_heads`);
    }
    // subtrees of ten (bulk 10k+1 .. 10k+9 under bulk 10k), then all of them deleted
    await seedQ(`UPDATE content_nodes c SET parent_id = t.id, written_parent_id = t.id FROM content_nodes t
                  WHERE c.space_id = $1 AND t.space_id = $1 AND t.slug = 'bulk-' || ((substr(c.slug, 6)::int / 10) * 10) AND t.id <> c.id`, [space]);
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE space_id = $1`, [space]);
    await q(`ANALYZE`);
    return space;
  });
  return { node, p, space };
}
