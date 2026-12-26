// What a scheduled exchange makes of the server's answers over the real HTTP way to it (services/peerJoin.ts hubScheduleDeps, services/peerSchedule.ts;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §2.5): a 5xx, whatever its body says, is the server failing for now and is backed off, never a
// refusal that stops the schedule; a busy server is asked again in a minute; a removed device stops. The server is a small HTTP server of the test on this
// computer; the device is this test's database with a joined `hub` row.
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { hubScheduleDeps } from "../services/peerJoin.js";
import { exchangeWithHub, peerCentre } from "../services/peerExchange.js";
import { dutyState, onlyOnDuty, takeDutyBack } from "../services/dutyNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { hubSyncOf } from "../services/peerSchedule.js";
import { localNodeId } from "../spine/stamps.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The fake server's answer to every /api/peer request, and to the public GET /api/peer/node when `nodeAnswer` is set (else the same `answer`). */
let answer: { status: number; body: unknown } = { status: 500, body: { error: "internal" } };
let nodeAnswer: { status: number; body: unknown } | null = null;
let server: Server;
let hubUrl = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const a = req.url === "/api/peer/node" && nodeAnswer ? nodeAnswer : answer;
    res.writeHead(a.status, { "content-type": "application/json" });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  hubUrl = `http://127.0.0.1:${port}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let switchWas: string | undefined;
beforeEach(() => { switchWas = process.env.ONDEN_PEER_TRANSPORT; process.env.ONDEN_PEER_TRANSPORT = "1"; });
afterEach(async () => {
  if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
  nodeAnswer = null;
  await q(`DELETE FROM sync_peers`);
});

/** This database as a device that joined the fake server; answers the server's node id as the device recorded it. */
async function joined(): Promise<string> {
  const ws = await getWorkspaceId();
  const own = await localNodeId();
  const hub = randomUUID();
  await q(`DELETE FROM sync_peers WHERE peer_role = 'hub'`);
  await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
           VALUES ($1, 'hub', $2, $3, 'server', 'server', $4, 'ondp_test', 1, $2)`, [ws, hub, own, hubUrl]);
  return hub;
}

describe.skipIf(!isTestDatabase())("a scheduled exchange over HTTP: the server's answers", () => {
  it("a 5xx with a code in its body (internal, workspace_busy, anything) is backed off like no answer; the schedule never stops on it", async () => {
    await joined();
    for (const body of [{ error: "internal" }, { error: "workspace_busy" }, { error: "some_new_code" }, "not json"]) {
      answer = { status: body === "not json" ? 502 : 500, body };
      const outcome = await hubScheduleDeps.exchange();
      expect(outcome && !outcome.done ? outcome.code : "done", JSON.stringify(body)).toBe("peer_unreachable");
    }
    const sync = hubSyncOf((await hubScheduleDeps.readRow())!);
    expect(sync.standing).toBe("retrying");
    expect(sync.nextTryAt).not.toBeNull();
    expect((await q<{ failures: number }>(`SELECT failures FROM sync_peers WHERE peer_role = 'hub'`)).rows[0]!.failures).toBe(4);
  });

  it("a success whose body is not there (a stream that stopped) is no answer either: backed off", async () => {
    await joined();
    answer = { status: 200, body: null };
    const outcome = await hubScheduleDeps.exchange();
    expect(outcome && !outcome.done ? outcome.code : "done").toBe("peer_unreachable");
    expect(hubSyncOf((await hubScheduleDeps.readRow())!).standing).toBe("retrying");
  });

  it("a busy server (503 workspace_busy, 429 rate_limited) is asked again in a minute and not counted; a removed device (403 peer_revoked) stops", async () => {
    await joined();
    let row = (await hubScheduleDeps.readRow())!;
    for (const busy of [{ status: 503, body: { error: "workspace_busy" } }, { status: 429, body: { error: "rate_limited" } }]) {
      answer = busy;
      const before = Date.now();
      await hubScheduleDeps.exchange();
      row = (await hubScheduleDeps.readRow())!;
      expect([hubSyncOf(row).standing, row.failures, row.last_refusal_code], busy.body.error).toEqual(["waiting", 0, busy.body.error]);
      expect(row.next_try_at!.getTime() - before).toBeGreaterThanOrEqual(59_000);
    }
    answer = { status: 403, body: { error: "peer_revoked" } };
    await hubScheduleDeps.exchange();
    row = (await hubScheduleDeps.readRow())!;
    expect([hubSyncOf(row).standing, row.next_try_at]).toEqual(["stopped", null]);
  });

  it("a fault of this computer's own database (a SQLSTATE such as 57014) is thrown, not taken for a refusal: the schedule backs off (noteFault)", async () => {
    const ws = await getWorkspaceId();
    const fault = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    const records = { read: async () => ({ hubNode: "c", ownNodeAtPairing: "d", turn: null, offered: null, duty: false, centreExchange: null }), keepOffer: async () => {}, keepTurn: async () => {}, note: async () => {}, keepCentreExchange: async () => {}, keepStuck: async () => {} };
    const here = { nodeId: async () => "d", refuseIfIdKept: async () => {}, have: async () => ({}), read: async () => [], take: async () => { throw fault; }, chunksWanted: async () => [], readChunks: async () => [], takeChunks: async () => ({ stored: 0, promoted: 0 }), now: () => Date.now() };
    const hub = { node: async () => null, have: async () => { throw fault; }, pull: async () => [], push: async () => ({ stored: 0, advanced: {} }), chunks: async () => [], giveChunks: async () => ({ stored: 0, promoted: 0, broken: 0, want: [] }) };
    await expect(exchangeWithHub(ws, { hub, records, here })).rejects.toBe(fault);
  });

  it("a credential the server no longer knows (401): the same server says removed; a server with another id now was restored (§3.6), and the device is not told it was removed", async () => {
    const hub = await joined();
    answer = { status: 401, body: { error: "unauthorized" } };
    // the same server: removed
    nodeAnswer = { status: 200, body: { node: hub } };
    let outcome = await hubScheduleDeps.exchange();
    expect(outcome && !outcome.done ? outcome.code : "done").toBe("unauthorized");
    // a server that does not answer its id: nothing better is known, still what it said
    nodeAnswer = { status: 503, body: { error: "workspace_busy" } };
    outcome = await hubScheduleDeps.exchange();
    expect(outcome && !outcome.done ? outcome.code : "done").toBe("unauthorized");
    // another id at the same address: restored from a backup older than the pairing
    nodeAnswer = { status: 200, body: { node: randomUUID() } };
    outcome = await hubScheduleDeps.exchange();
    expect(outcome && !outcome.done ? outcome.code : "done").toBe("peer_hub_changed");
    const row = (await hubScheduleDeps.readRow())!;
    expect([hubSyncOf(row).standing, hubSyncOf(row).refusal, row.next_try_at]).toEqual(["stopped", "peer_hub_changed", null]);
  });
});

describe.skipIf(!isTestDatabase())("which node runs the jobs with outside effects (services/dutyNode.ts, §2.13)", () => {
  const ran: string[] = [];
  const job = onlyOnDuty(() => { ran.push("ran"); });
  const runs = async () => { ran.length = 0; await job(); return ran.length === 1; };
  /** Adds a paired device row and answers its node id. */
  const device = async (duty: boolean, revoked = false): Promise<string> => {
    const node = randomUUID();
    await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, joined_cut, joined_from, duty_taken_at, revoked_at)
             VALUES ($1, 'device', $2, $3, '辦公室的筆電', 'desktop', $4, 1, $3, $5, $6)`,
    [await getWorkspaceId(), node, await localNodeId(), randomUUID(), duty ? new Date() : null, revoked ? new Date() : null]);
    return node;
  };

  it("with the switch off every node runs them, as before the transport", async () => {
    await joined();
    process.env.ONDEN_PEER_TRANSPORT = "0"; // explicitly off: unset now means on
    expect(await runs()).toBe(true);
  });

  it("a joined desktop runs them only once the owner moved them there; its server runs them until then, and stops while a device it did not remove holds them", async () => {
    // a server (no hub row), no device holds them: it runs them
    expect(await runs()).toBe(true);
    await device(false);
    expect(await runs()).toBe(true);
    // a removed device's word counts for nothing
    await device(true, true);
    expect(await runs()).toBe(true);
    await device(true);
    expect(await runs()).toBe(false);
    await q(`DELETE FROM sync_peers`);
    // a desktop that joined: not until the owner moves them here
    await joined();
    expect(await runs()).toBe(false);
    await q(`UPDATE sync_peers SET duty_taken_at = now() WHERE peer_role = 'hub'`);
    expect(await runs()).toBe(true);
  });

  it("a computer that held them and was cleared to join again comes back under a new id: its old row keeps the word, and the centre's owner takes them back there", async () => {
    const ws = await getWorkspaceId();
    const ownerWas = (await q<{ owner_actor_id: string | null }>(`SELECT owner_actor_id FROM workspaces WHERE id = $1`, [ws])).rows[0]!.owner_actor_id;
    const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    try {
      // the old id held the duty and was never removed (away too long, or two copies seen); the same computer paired again under a new id, holding nothing
      const oldNode = await device(true);
      await device(false);
      expect(await runs()).toBe(false);
      const held = await dutyState(owner);
      expect(held).toMatchObject({ node: "server", where: "device", deviceName: "辦公室的筆電" });
      // another workspace's (or no) device: refused, nothing cleared
      await expect(takeDutyBack(owner, "00000000-0000-0000-0000-000000000000")).rejects.toMatchObject({ code: "peer_device_unknown" });
      expect(await runs()).toBe(false);
      expect(await takeDutyBack(owner, (held as { deviceId: string }).deviceId)).toEqual({ node: "server", where: "here", deviceName: null, deviceId: null });
      expect(await runs()).toBe(true);
      // a computer that still holds them says so at its next exchange and has them again (the owner's screen on the server says so)
      await peerCentre.records.noteDuty!({ workspaceId: ws, peerNode: oldNode }, true);
      expect(await runs()).toBe(false);
      // only on the centre: a desktop that joined moves them from its own screen
      await q(`DELETE FROM sync_peers`);
      await joined();
      await expect(takeDutyBack(owner, (held as { deviceId: string }).deviceId)).rejects.toMatchObject({ code: "peer_is_device" });
    } finally {
      await setWorkspaceOwner(ws, ownerWas);
    }
  });

  it("a centre hears the device's word at its `have` step, and only then stops (or starts again)", async () => {
    const node = randomUUID();
    await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, joined_cut, joined_from)
             VALUES ($1, 'device', $2, $3, '辦公室的筆電', 'desktop', $4, 1, $3)`, [await getWorkspaceId(), node, await localNodeId(), randomUUID()]);
    const peer = { workspaceId: await getWorkspaceId(), peerNode: node };
    expect(await runs()).toBe(true);
    await peerCentre.records.noteDuty!(peer, true);
    expect(await runs()).toBe(false);
    await peerCentre.records.noteDuty!(peer, false);
    expect(await runs()).toBe(true);
  });
});
