// The owner is each node's own (not carried by sync: test/carriedColumns.integration.test.ts PER_NODE). So two nodes that exchange never hold different owners:
//   - handing the workspace over on a centre removes every device the previous owner added (services/peerAdmission.ts removeDevicesOfPreviousOwner): their
//     credentials open nothing and their bundles are refused, so a device of the previous owner cannot resume exchanging, holding the previous owner, after the new
//     owner removes the previous one;
//   - a device that joined a centre refuses the hand-over (409 owner_transfer_on_device), and nothing changes.
// Negative controls: a device the owner removed before is left as it was; a centre with no device hands over as before.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pool, q } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { standardWorld } from "./helpers/sessionWorld.js";
import { seedQ } from "./helpers/seedQ.js";
import { transferOwnership } from "../services/ownerTransfer.js";
import { sha256Hex } from "../utils.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));

describe.skipIf(!isTestDatabase())("handing the workspace over and the previous owner's devices", () => {
  let w: Awaited<ReturnType<typeof standardWorld>>;
  beforeEach(async () => {
    w = await standardWorld(`devices-${randomUUID().slice(0, 6)}`);
    ownWorkspace = w.ws;
    await q(`UPDATE actors SET name = 'Member' WHERE id = $1`, [w.member.id]);
  }, 120_000);
  // the device's `hub` row makes the whole database a device (the checks that ask it do not look at the workspace): it goes with its test, or every later
  // file runs on a device (the guard in dbDefinitionsGuard.ts fails a file that leaves one)
  afterEach(async () => { await q(`DELETE FROM sync_peers WHERE workspace_id = $1 AND peer_role = 'hub'`, [w.ws]); });
  afterAll(async () => { await pool.end(); });

  /** A device row as the centre keeps it after pairing (services/peerAdmission.ts), and its node admitted. */
  async function device(name: string, revoked = false): Promise<{ id: string; node: string }> {
    const node = randomUUID();
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, joined_cut, revoked_at)
       VALUES ($1, 'device', $2, 'centre-node', $3, 'desktop', $4, 1, $5) RETURNING id::text`,
      [w.ws, node, name, sha256Hex(randomBytes(32).toString("base64url")), revoked ? new Date() : null])).rows[0]!.id;
    await seedQ(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [w.ws, node, revoked ? "revoked" : "admitted"]);
    return { id, node };
  }
  const rowOf = async (id: string) => (await q<{ revoked: boolean; hash: string }>(
    `SELECT revoked_at IS NOT NULL AS revoked, credential_hash AS hash FROM sync_peers WHERE id = $1`, [id])).rows[0]!;
  const vouched = async (node: string) => (await q<{ v: string }>(`SELECT vouched_by AS v FROM sync_origins WHERE workspace_id = $1 AND origin = $2`, [w.ws, node])).rows[0]?.v;
  const owner = async () => (await q<{ o: string }>(`SELECT owner_actor_id::text AS o FROM workspaces WHERE id = $1`, [w.ws])).rows[0]!.o;

  it("on a centre: every device of the previous owner is removed with the hand-over (credential replaced, bundles refused)", async () => {
    const laptop = await device("筆電"), desktop = await device("桌機");
    const hashBefore = (await rowOf(laptop.id)).hash;
    await transferOwnership(w.owner.ctx, w.ws, { toActorId: w.member.id, confirmName: "Member" });
    expect(await owner()).toBe(w.member.id);
    for (const d of [laptop, desktop]) {
      expect((await rowOf(d.id)).revoked).toBe(true);
      expect(await vouched(d.node)).toBe("revoked");
    }
    expect((await rowOf(laptop.id)).hash).not.toBe(hashBefore);
  });

  it("on a device that joined a centre: refused, and nothing changes", async () => {
    await seedQ(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
                 VALUES ($1, 'hub', 'centre-node', 'this-node', '伺服器', 'server', 'https://centre.example.test', 'a-credential', 1, 'centre-node')`, [w.ws]);
    await expect(transferOwnership(w.owner.ctx, w.ws, { toActorId: w.member.id, confirmName: "Member" }))
      .rejects.toMatchObject({ status: 409, body: { error: "owner_transfer_on_device" } });
    expect(await owner()).toBe(w.owner.id);
  });

  it("negative control: a device removed before is left as it was, and a centre with no device hands over as before", async () => {
    const old = await device("舊的", true);
    const hashBefore = (await rowOf(old.id)).hash;
    await transferOwnership(w.owner.ctx, w.ws, { toActorId: w.member.id, confirmName: "Member" });
    expect(await owner()).toBe(w.member.id);
    expect((await rowOf(old.id)).hash).toBe(hashBefore);
  });
});
