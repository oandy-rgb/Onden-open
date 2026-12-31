// `{{task}}` and `{{review}}` are functions since data shape 55 (spine/syncDataShape.ts). A device of shape 54 reads such a line as not a task and
// would put its task in the trash; the two take nothing from each other instead, and once the older one is updated both hold the one task.
// A database per node; the real write routes and change bundles.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { RealNode, currentNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { loaded, mergeWorld, on, savedFrom } from "./helpers/noteMergeWorld.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** `old`: the node still on shape 54. */
const build = vi.hoisted(() => ({ old: null as object | null, current: (): object | null => null }));
vi.mock("../spine/syncDataShape.js", async (original) => {
  const real = await original<typeof import("../spine/syncDataShape.js")>();
  return { ...real, get SYNC_DATA_SHAPE_VERSION() { return build.old !== null && build.current() === build.old ? 54 : real.SYNC_DATA_SHAPE_VERSION; } };
});
build.current = currentNode;

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { build.old = null; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The tasks the note's lines made, and whether each is in the trash. */
const tasksOf = (p: Peer, noteId: string) => on(p, async () => (await q<{ id: string; deleted: boolean }>(
  `SELECT t.id::text, t.deleted_at IS NOT NULL AS deleted FROM content_nodes t
    WHERE t.parent_id = $1 AND EXISTS (SELECT 1 FROM function_refs r WHERE r.holder_node_id = t.id AND r.function_id = 'tasks') ORDER BY t.id`, [noteId])).rows);

describe.skipIf(!isTestDatabase())("a `{{task}}` line and a device of the shape before", () => {
  it("a device on shape 54 takes no bundle from one on this shape, nor gives one; the task stays; once updated both hold it", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    build.old = b.node;
    await savedFrom(a, id, (text) => `- [ ] 交期末報告 {{task}}\n\n${text}`);
    const made = await tasksOf(a, id);
    expect(made).toEqual([{ id: made[0]!.id, deleted: false }]);
    const onB = await loaded(b, id);

    await expect(exchange(a, b)).rejects.toMatchObject({ code: "bundle_data_shape" });
    await expect(exchange(b, a)).rejects.toMatchObject({ code: "bundle_data_shape" });
    expect(await loaded(b, id)).toBe(onB);
    expect(await tasksOf(b, id)).toEqual([]);
    expect(await tasksOf(a, id)).toEqual(made);

    build.old = null;
    await exchange(a, b);
    await exchange(b, a);
    expect(await loaded(b, id)).toBe(await loaded(a, id));
    expect(await tasksOf(a, id)).toEqual(made);
    expect(await tasksOf(b, id)).toEqual(made);
  }, 120_000);
});
