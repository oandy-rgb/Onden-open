// A device whose copy could not be kept after the snapshot came in (the browser version: its storage full) must not tell the centre it joined at the next press
// either (services/peerJoin.ts joinHub, useDurableWrites). The first press keeps nothing and tells the centre nothing; at the second, the cut is already in this
// database (memory, on the browser) and no snapshot is taken again, and the copy is kept BEFORE the centre is told: told first and lost after, the device would come
// back empty to a centre that sends it no snapshot again. Found in review of transport batch 11 (the keep ran only when a snapshot was taken at that press).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newPerson, newWorkspace } from "./helpers/sessionWorld.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";

/** What happened, in order: the device's keep (and whether it failed) and each call to the centre. */
const steps = vi.hoisted(() => ({ log: [] as string[], cut: null as number | null }));
vi.mock("../services/hubCall.js", async (original) => ({
  ...await original<typeof import("../services/hubCall.js")>(),
  callHub: async (_hubUrl: string, path: string) => {
    steps.log.push(`centre ${path}`);
    if (path === "/api/peer/snapshot") return new Response("snapshot", { status: 200 });
    return new Response(JSON.stringify({ joined: true }), { status: 200, headers: { "content-type": "application/json" } });
  },
}));
vi.mock("../services/stampedSnapshotStream.js", async (original) => ({
  ...await original<typeof import("../services/stampedSnapshotStream.js")>(),
  // the snapshot taken in: from now on the join's own record holds its cut
  importSnapshotStream: async () => { steps.cut = 42; return { pages: 1, rows: 1 }; },
  joinedCut: async () => steps.cut,
}));
let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

const { joinHub, useDurableWrites } = await import("../services/peerJoin.js");
const { CodedStatusError } = await import("../statusError.js");

describe.skipIf(!isTestDatabase())("a join whose copy could not be kept", () => {
  let owner: Awaited<ReturnType<typeof newPerson>>;
  beforeAll(async () => {
    ownWorkspace = await newWorkspace("keep-before-joined");
    owner = await newPerson(ownWorkspace, "Owner");
    await setWorkspaceOwner(ownWorkspace, owner.id);
    await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential) VALUES ($1, 'hub', $2, $3, 'centre', 'server', 'https://centre.test', 'ondp_x')`,
      [ownWorkspace, randomUUID(), randomUUID()]);
  });
  afterAll(async () => {
    useDurableWrites(async () => {});
    await q(`DELETE FROM sync_peers WHERE workspace_id = $1`, [ownWorkspace]);
  });

  it("tells the centre nothing until the copy is kept, also at the press after a failed keep", async () => {
    let fail = true;
    useDurableWrites(async () => {
      steps.log.push(fail ? "keep failed" : "kept");
      if (fail) throw new CodedStatusError(507, "peer_copy_not_kept", "storage full");
    });
    const first = await joinHub(owner.ctx).then(() => "joined", (e: unknown) => (e as { code?: string }).code);
    expect(first).toBe("peer_copy_not_kept");
    expect(steps.log).toEqual(["centre /api/peer/snapshot", "keep failed"]);

    // the next press: the cut is in this database already (no second snapshot); it fails to keep again: still nothing told
    steps.log.length = 0;
    const second = await joinHub(owner.ctx).then(() => "joined", (e: unknown) => (e as { code?: string }).code);
    expect(second).toBe("peer_copy_not_kept");
    expect(steps.log).toEqual(["keep failed"]);

    // space came free: kept first, then told
    fail = false;
    steps.log.length = 0;
    await joinHub(owner.ctx);
    expect(steps.log).toEqual(["kept", "centre /api/peer/joined", "kept"]);
    const row = (await pool.query(`SELECT joined_cut::text AS cut FROM sync_peers WHERE workspace_id = $1 AND peer_role = 'hub'`, [ownWorkspace])).rows[0];
    expect(row.cut).toBe("42");
  });
});
