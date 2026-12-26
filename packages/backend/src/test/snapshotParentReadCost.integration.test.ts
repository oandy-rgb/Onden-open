// What a snapshot of a workspace whose notes mostly sit under another note reads of `content_nodes`: a page of notes looks each parent up
// (spine/snapshotTables.json `parent_id`), and the pages grow with the notes, so a look-up that reads the table whole makes the export quadratic (issue #3081).
// Counted as the database counts it (rows read), never as time, at two sizes four times apart, on the node that is read and on the one that joins.
// realPostgresAlso: the plan of each look-up is the server's
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { allowUnstampedWrite, dbDriver, q, withTransaction } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import { readStampedPages } from "../services/stampedSnapshot.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { StampedPage } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { awaitCountsOfEveryConnection, stopAutovacuum } from "./helpers/statisticsOfEveryConnection.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { rowsReadByTable } from "./helpers/rowsRead.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

async function measuredNode(name: string): Promise<RealNode> {
  const node = await openNode(name); open.push(node);
  await onNode(node, async () => { await stopAutovacuum(); await q(`ANALYZE`); });
  return node;
}

async function contentRowsRead(run: () => Promise<void>): Promise<number> {
  await awaitCountsOfEveryConnection();
  const before = (await rowsReadByTable()).get("content_nodes") ?? 0;
  await run();
  await awaitCountsOfEveryConnection();
  return ((await rowsReadByTable()).get("content_nodes") ?? 0) - before;
}

/** Small pages, so that the pages of 500 notes are already many, as a large workspace's are at the real page size. */
const PAGE_BYTES = 64 * 1024;
const PARENTS = 10;

/** `count` notes, all but the first ten under one of those ten: what reading the snapshot and joining from it read of `content_nodes`. */
async function nestedSnapshot(count: number): Promise<{ read: number; join: number; pages: number; nested: number }> {
  const source = await measuredNode(`nested-${count}`);
  const world = await buildSourceWorld(source);
  await onNode(source, async () => {
    const ids = Array.from({ length: count }, () => randomUUID());
    await withTransaction(() => withEventTransaction(world.ws, async () => {
      for (const [i, id] of ids.entries()) {
        await createNote({ actor: world.owner, workspaceId: world.ws, id, title: `Note ${i}`, markdown: `Note ${i}`, spaceId: world.spaceA,
          ...(i >= PARENTS ? { parentId: ids[i % PARENTS]! } : {}), event: { uiContext: "test.import" } });
      }
    }));
  });
  // once, uncounted: the first read stamps the rows nothing has stamped yet (a write, not a page)
  const cap = await capture(source, world, PAGE_BYTES);
  const pages: StampedPage[] = [];
  let read = 0;
  await onNode(source, async () => {
    await q(`ANALYZE`);
    read = await contentRowsRead(async () => {
      await readStampedPages(world.owner, world.ws, { since: null, before: null, layer: "rows", pageBytes: PAGE_BYTES }, async (p) => { pages.push(p); });
    });
  });
  const joining = await measuredNode(`nested-join-${count}`);
  const join = await onNode(joining, () => contentRowsRead(() => fillFrom(joining, world, cap, { rowsOnly: true })));
  const nested = await onNode(joining, async () => Number((await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM content_nodes WHERE workspace_id = $1 AND parent_id IS NOT NULL AND title LIKE 'Note %'`, [world.ws])).rows[0]!.n));
  console.log(`[snapshot parent read cost] ${dbDriver}: ${count} notes, ${pages.length} pages: content_nodes read ${read} rows by the export, ${join} by the join`);
  return { read, join, pages: pages.length, nested };
}

/** Four times the notes may read at most 4 × 1.15 times the rows (quadratic is 16). */
const MAX_ROWS_RATIO = 4 * 1.15;

let measured: Promise<[Awaited<ReturnType<typeof nestedSnapshot>>, Awaited<ReturnType<typeof nestedSnapshot>>]> | undefined;
const measure = () => (measured ??= (async () => [await nestedSnapshot(500), await nestedSnapshot(2000)] as [Awaited<ReturnType<typeof nestedSnapshot>>, Awaited<ReturnType<typeof nestedSnapshot>>])());

describe.skipIf(!isTestDb)("a snapshot of notes that mostly have a parent", () => {
  it("500 and 2,000 notes: the export reads content_nodes linearly, and the joiner has every parent", async () => {
    const [small, large] = await measure();
    expect([small.nested, large.nested]).toEqual([500 - PARENTS, 2000 - PARENTS]);
    expect(large.pages).toBeGreaterThan(small.pages * 2);
    expect(large.read / small.read, `${small.read} → ${large.read}`).toBeLessThanOrEqual(MAX_ROWS_RATIO);
  }, 900_000);

  it("500 and 2,000 notes: the join reads content_nodes linearly", async () => {
    const [small, large] = await measure();
    expect(large.join / small.join, `${small.join} → ${large.join}`).toBeLessThanOrEqual(MAX_ROWS_RATIO);
  }, 900_000);
});

/** The deferred check that a note is in its parent's space (db/schema.sql content_nodes_check_space), on a connection that planned its look-ups while
 *  content_nodes held a few notes: it must go on reading by index once the table has grown, with no new statistics. One transaction, so one connection. */
describe.skipIf(!isTestDb)("the check of a note's space, planned while the workspace was small", () => {
  it("reads a few rows of content_nodes for each note written after the table has grown", async () => {
    const node = await measuredNode("space-check");
    const world = await buildSourceWorld(node);
    const added = 500;
    const read = await onNode(node, () => allowUnstampedWrite("test: raw rows, the cost of one commit check", () => withTransaction(async () => {
      await q(`SET CONSTRAINTS content_nodes_check_space IMMEDIATE`);
      const parent = randomUUID();
      const under = (id: string, parentId: string | null, title: string) => q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id, parent_id)
        VALUES ($1, $2, 'manual', 'content', $3, $3, '', $4, $5)`, [id, world.ws, title, world.spaceA, parentId]);
      await under(parent, null, "top");
      for (let i = 0; i < 10; i++) await under(randomUUID(), parent, `small-${i}`);
      const rows = async () => (await rowsReadByTable("pg_stat_xact_user_tables")).get("content_nodes") ?? 0;
      // the rows come in with the check held back, so that what is counted is the check alone
      await q(`SET CONSTRAINTS content_nodes_check_space DEFERRED`);
      for (let i = 0; i < added; i++) await under(randomUUID(), parent, `grown-${i}`);
      const before = await rows();
      await q(`SET CONSTRAINTS content_nodes_check_space IMMEDIATE`);
      return (await rows()) - before;
    })));
    console.log(`[snapshot parent read cost] ${dbDriver}: ${added} notes under a parent, the check planned small: it read ${read} rows of content_nodes`);
    // a few rows a note (itself, its parent, its children): a read of the whole table once a note is hundreds
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(20 * added);
  }, 900_000);
});
