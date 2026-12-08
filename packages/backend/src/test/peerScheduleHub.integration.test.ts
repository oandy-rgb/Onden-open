// What a scheduled exchange makes of the server's answers over the real HTTP way to it (services/peerJoin.ts hubScheduleDeps, services/peerSchedule.ts;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §2.5): a 5xx, whatever its body says, is the server failing for now and is backed off, never a
// refusal that stops the schedule; a busy server is asked again in a minute; a removed device stops. The server is a small HTTP server of the test on this
// computer; the device is this test's database with a joined `hub` row.
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { hubScheduleDeps } from "../services/peerJoin.js";
import { exchangeWithHub } from "../services/peerExchange.js";
import { hubSyncOf } from "../services/peerSchedule.js";
import { localNodeId } from "../spine/stamps.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The fake server's answer to every /api/peer request. */
let answer: { status: number; body: unknown } = { status: 500, body: { error: "internal" } };
let server: Server;
let hubUrl = "";

beforeAll(async () => {
  server = createServer((_req, res) => { res.writeHead(answer.status, { "content-type": "application/json" }); res.end(JSON.stringify(answer.body)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  hubUrl = `http://127.0.0.1:${port}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let switchWas: string | undefined;
beforeEach(() => { switchWas = process.env.ONDEN_PEER_TRANSPORT; process.env.ONDEN_PEER_TRANSPORT = "1"; });
afterEach(async () => {
  if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
  await q(`DELETE FROM sync_peers WHERE peer_role = 'hub'`);
});

/** This database as a device that joined the fake server. */
async function joined(): Promise<void> {
  const ws = await getWorkspaceId();
  const own = await localNodeId();
  const hub = randomUUID();
  await q(`DELETE FROM sync_peers WHERE peer_role = 'hub'`);
  await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
           VALUES ($1, 'hub', $2, $3, 'server', 'server', $4, 'ondp_test', 1, $2)`, [ws, hub, own, hubUrl]);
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
    const records = { read: async () => ({ hubNode: "c", ownNodeAtPairing: "d", turn: null, offered: null }), keepOffer: async () => {}, keepTurn: async () => {}, note: async () => {} };
    const here = { nodeId: async () => "d", have: async () => ({}), read: async () => [], take: async () => { throw fault; }, now: () => Date.now() };
    const hub = { have: async () => { throw fault; }, pull: async () => [], push: async () => ({ stored: 0, advanced: {} }) };
    await expect(exchangeWithHub(ws, { hub, records, here })).rejects.toBe(fault);
  });
});
