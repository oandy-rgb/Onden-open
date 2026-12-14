// One of the owner's devices lists the owner's devices and removes one, on the centre (services/peerAdmission.ts listMyDevicesForDevice,
// removeMyDeviceForDevice; docs/architecture/proposals/local-node-account-mode-2026-12-07.md §10, question 2): the list on the device's credential alone, removing
// only with the owner's password of the centre, checked as a fresh confirmation (counted and locked like every other). A removed device's credential opens
// nothing any more; a wrong password removes nothing. Real better-auth accounts in the isolated test database.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { listMyDevicesForDevice, removeMyDeviceForDevice, requirePeer, resolvePeerCredential } from "../services/peerAdmission.js";
import { localNodeId } from "../spine/stamps.js";
import type { ActorCtx, PeerCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";

process.env.ONDEN_SIGNUP = "open"; // the sign-up rule is not what is tested here (auth.ts reads it once, at import)
const { auth } = await import("../auth.js");

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const codeOf = (promise: Promise<unknown>) => promise.then(() => "resolved", (error: { code?: string; name?: string }) => error.code ?? error.name);

describe.skipIf(!isTestDb)("the owner's devices, asked by one of them (Settings › My devices on a device)", () => {
  let ws: string;
  let owner: ActorCtx;
  let ownerBefore: string | null;
  const password = `Pw-${randomUUID()}`;
  let switchWas: string | undefined;

  beforeAll(async () => {
    await (await auth.$context).runMigrations();
    ws = await getWorkspaceId();
    ownerBefore = (await q<{ owner_actor_id: string | null }>(`SELECT owner_actor_id FROM workspaces WHERE id = $1`, [ws])).rows[0]!.owner_actor_id;
  }, 60_000);
  beforeEach(async () => {
    switchWas = process.env.ONDEN_PEER_TRANSPORT;
    process.env.ONDEN_PEER_TRANSPORT = "1";
    const userId = (await auth.api.signUpEmail({ body: { name: "Owner", email: `${randomUUID()}@owner-devices.test`, password } })).user.id;
    owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    await q(`UPDATE actors SET external_id = $1 WHERE id = $2`, [userId, owner.id]);
    await setWorkspaceOwner(ws, owner.id);
  });
  afterEach(async () => {
    if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
    await q(`DELETE FROM sync_peers WHERE peer_role = 'device'`);
    await setWorkspaceOwner(ws, ownerBefore);
  });

  /** A device the owner added and that joined: its row on the centre, and its credential. */
  async function device(name: string): Promise<{ id: string; credential: string; peer: PeerCtx }> {
    const credential = `ondp_${randomBytes(32).toString("base64url")}`;
    const id = (await q<{ id: string }>(
      `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, credential_used_at, joined_cut, joined_from)
       VALUES ($1, 'device', $2, $3, $4, 'browser', $5, now(), 1, $3) RETURNING id`, [ws, randomUUID(), await localNodeId(), name, sha256(credential)])).rows[0]!.id;
    return { id, credential, peer: (await resolvePeerCredential(credential))! };
  }
  const revoked = async (id: string) => (await q<{ revoked: boolean }>(`SELECT revoked_at IS NOT NULL AS revoked FROM sync_peers WHERE id = $1`, [id])).rows[0]!.revoked;

  it("lists the owner's devices on the device's credential alone (names and standings, never a credential)", async () => {
    const phone = await device("手機的瀏覽器");
    await device("辦公室的筆電");
    const list = await listMyDevicesForDevice(phone.peer);
    expect(list.map((d) => d.name).sort()).toEqual(["手機的瀏覽器", "辦公室的筆電"]);
    expect(JSON.stringify(list)).not.toContain("ondp_");
  });

  it("removes another device with the owner's right password: its credential opens nothing any more", async () => {
    const phone = await device("手機的瀏覽器");
    const lost = await device("遺失的平板");
    expect(await removeMyDeviceForDevice(phone.peer, lost.id, password)).toEqual({ removed: true });
    expect(await revoked(lost.id)).toBe(true);
    expect(await resolvePeerCredential(lost.credential)).toBeNull();
    expect((await listMyDevicesForDevice(phone.peer)).map((d) => d.name)).toEqual(["手機的瀏覽器"]);
  });

  it("a wrong password removes nothing and says so; enough wrong ones lock even the right one out", async () => {
    const phone = await device("手機的瀏覽器");
    const other = await device("辦公室的筆電");
    expect(await codeOf(removeMyDeviceForDevice(phone.peer, other.id, "not the password"))).toBe("fresh_proof_wrong_password");
    expect(await revoked(other.id)).toBe(false);
    for (let i = 0; i < 4; i++) await codeOf(removeMyDeviceForDevice(phone.peer, other.id, "not the password"));
    expect(await codeOf(removeMyDeviceForDevice(phone.peer, other.id, password))).toBe("fresh_proof_locked");
    expect(await revoked(other.id)).toBe(false);
  });

  it("only a device credential is asked: a signed-in person is not a device, and nothing presented is 401", async () => {
    expect(await codeOf(Promise.resolve().then(() => requirePeer(null, owner)))).toBe("AuthorityError");
    expect(await codeOf(Promise.resolve().then(() => requirePeer(null, null)))).toBe("UnauthorizedError");
    expect(await resolvePeerCredential(`ondp_${randomBytes(32).toString("base64url")}`)).toBeNull();
  });

  it("an id that is no device of the owner's is refused, and nothing else changes (control: the asking device stays)", async () => {
    const phone = await device("手機的瀏覽器");
    expect(await codeOf(removeMyDeviceForDevice(phone.peer, randomUUID(), password))).toBe("peer_device_unknown");
    expect(await revoked(phone.id)).toBe(false);
  });
});
