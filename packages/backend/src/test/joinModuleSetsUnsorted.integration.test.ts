// A workspace whose module set was stored before migration 209 sorted it (production's modules_confirmed was ["rss", "website", "ai"]: migration 159 appended
// "ai") is joined by a new device (the owner's first join against a copy of production, 2026-12-14). The snapshot carries the array as stored; the device's INSERT
// sorts it (209's BEFORE trigger), so the two digests differed and the join was refused at its end (join_digest_mismatch "workspaces (rows, +0)"). Migration
// 308 stores such a set sorted, with no new stamp; after it the join is accepted. scripts/join-dry-run.sh runs the same check on a copy of a real database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { compareDigests } from "../spine/snapshotSql.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, digestAs, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const MIGRATION = join(import.meta.dirname, "../../db/migrations/308_module_sets_stored_sorted.sql");
const AS_PRODUCTION_HELD = ["rss", "website", "ai"];

describe.skipIf(!isTestDatabase())("a module set stored unsorted (before migration 209) and a device that joins", () => {
  let src: RealNode;
  const open: RealNode[] = [];
  let world: SourceWorld;
  const counts = () => onNode(src, async () => (await q<{ stamps: string; log: string }>(
    `SELECT (SELECT count(*) FROM sync_stamps)::text AS stamps, (SELECT count(*) FROM structure_log)::text AS log`)).rows[0]!);
  const stored = () => onNode(src, async () => (await q<{ confirmed: string[] }>(`SELECT modules_confirmed AS confirmed FROM workspaces WHERE id = $1`, [world.ws])).rows[0]!.confirmed);
  const receiver = async (name: string) => { const node = await openNode(name); open.push(node); return node; };

  /** The set as a database written before 209 holds it: the trigger that sorts stands aside for this one write, the stamp triggers do not. */
  const storeUnsorted = () => onNode(src, async () => {
    await seedQ(`ALTER TABLE workspaces DISABLE TRIGGER workspaces_sets_sorted`);
    await seedQ(`UPDATE workspaces SET modules_confirmed = $2::jsonb WHERE id = $1`, [world.ws, JSON.stringify(AS_PRODUCTION_HELD)]);
    await seedQ(`ALTER TABLE workspaces ENABLE TRIGGER workspaces_sets_sorted`);
  });
  const carried = (cap: Awaited<ReturnType<typeof capture>>) =>
    cap.pages.flatMap((p) => p.items).flatMap((i) => (i.kind === "row" && i.table === "workspaces" ? [i.values.modules_confirmed] : []));

  beforeAll(async () => {
    src = await openNode("source");
    open.push(src);
    world = await buildSourceWorld(src);
  }, 120_000);
  afterAll(async () => { for (const node of open) await node.close().catch(() => undefined); });

  it("is refused at the end of the join as long as the source holds it unsorted: the device stores it sorted, so the copy differs in the workspace row", async () => {
    await storeUnsorted();
    const cap = await capture(src, world, 12_000);
    expect(carried(cap), "the snapshot carries the set as the source stores it").toEqual([AS_PRODUCTION_HELD]);
    await expect(fillFrom(await receiver("before"), world, cap)).rejects.toThrow(/differs from the source in: workspaces \(rows, \+0\)$/);
  }, 120_000);

  it("migration 308 stores it sorted, stamps nothing and changes nothing when run again; then the join is accepted and the device holds what the source holds", async () => {
    await storeUnsorted();
    expect(await stored()).toEqual(AS_PRODUCTION_HELD);
    const before = await counts();
    await onNode(src, () => seedQ(readFileSync(MIGRATION, "utf8")));
    expect(await stored()).toEqual([...AS_PRODUCTION_HELD].sort());
    expect(await counts(), "the elements are the same: no stamp, no structure log line").toEqual(before);
    await onNode(src, () => seedQ(readFileSync(MIGRATION, "utf8")));
    expect(await counts()).toEqual(before);

    const cap = await capture(src, world, 12_000);
    expect(carried(cap)).toEqual([[...AS_PRODUCTION_HELD].sort()]);
    const dst = await receiver("after");
    await fillFrom(dst, world, cap);
    expect(compareDigests(cap.summary.digest, await digestAs(dst, world.ws, world.owner))).toEqual([]);
  }, 120_000);
});
