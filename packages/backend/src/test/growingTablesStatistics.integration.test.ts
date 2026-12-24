// A workspace that grows one write at a time keeps its tables' statistics current (issue #2001; spine/senderStatistics.ts
// refreshStatisticsOfGrowingTables): within any 32 root writes one checks the tables a note write fills and analyzes the stale ones; a large
// write (db.ts withBulkWrites) brings its own statistics up to date and does not check. The counter is the process's, so these assert what holds
// whatever writes ran before: 40 root writes contain at least one check.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withBulkWrites, withTransaction } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { awaitCountsOfEveryConnection } from "./helpers/statisticsOfEveryConnection.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** More root writes than one check's period (32), so at least one of them checks wherever the process's counter stands. */
const WRITES = 40;

async function world(name: string): Promise<{ node: RealNode; world: SourceWorld }> {
  const node = await openNode(name); open.push(node);
  return { node, world: await buildSourceWorld(node) };
}

/** content_nodes as if never analyzed (what a new table has): stale by the rule, whatever its size. The test role owns the catalog.
 *  Autovacuum leaves the table alone in this node's own database: it also writes reltuples (its runs are not in analyze_count),
 *  and then the last test saw statistics no write here had made. */
async function forgetStatistics(): Promise<void> {
  await q(`ALTER TABLE content_nodes SET (autovacuum_enabled = false)`);
  await q(`UPDATE pg_class SET reltuples = -1, relpages = 0 WHERE relname = 'content_nodes' AND relnamespace = 'public'::regnamespace AND relkind = 'r'`);
}

async function analyses(): Promise<number> {
  await awaitCountsOfEveryConnection();
  return Number((await q<{ n: string }>(`SELECT analyze_count::text AS n FROM pg_stat_user_tables WHERE relname = 'content_nodes'`)).rows[0]!.n);
}

async function reltuples(): Promise<number> {
  return Number((await q<{ n: string }>(`SELECT reltuples::text AS n FROM pg_class WHERE relname = 'content_nodes' AND relnamespace = 'public'::regnamespace`)).rows[0]!.n);
}

function notes(w: SourceWorld, count: number): Promise<void> {
  return (async () => {
    for (let i = 0; i < count; i++) {
      await createNote({ actor: w.owner, workspaceId: w.ws, id: randomUUID(), title: `Grown ${i}`, markdown: `Grown note ${i}`, spaceId: w.spaceA, event: { uiContext: "test.note" } });
    }
  })();
}

describe.skipIf(!isTestDb)("the statistics of the tables a write fills, as a workspace grows one write at a time", () => {
  it("40 ordinary writes, one transaction each: content_nodes, stale, is analyzed", async () => {
    const { node, world: w } = await world("grow-each");
    await onNode(node, async () => {
      await forgetStatistics();
      const before = await analyses();
      await notes(w, WRITES);
      expect(await analyses()).toBeGreaterThan(before);
      expect(await reltuples()).toBeGreaterThanOrEqual(0);
    });
  }, 600_000);

  it("40 ordinary writes in one transaction: content_nodes, stale, is analyzed inside it", async () => {
    const { node, world: w } = await world("grow-one");
    await onNode(node, async () => {
      await forgetStatistics();
      const before = await analyses();
      await withTransaction(() => notes(w, WRITES));
      expect(await analyses()).toBeGreaterThan(before);
    });
  }, 600_000);

  // The control of the one above: the same writes, declared a large write, do not check (withBulkWrites analyzes at its 32nd transaction; this is one).
  it("the same 40 writes in one transaction of a large write (withBulkWrites): not analyzed by the check", async () => {
    const { node, world: w } = await world("grow-bulk");
    await onNode(node, async () => {
      await forgetStatistics();
      const before = await analyses();
      await withBulkWrites(() => withTransaction(() => notes(w, WRITES)));
      expect(await analyses()).toBe(before);
      expect(await reltuples()).toBeLessThan(0);
    });
  }, 600_000);
});
