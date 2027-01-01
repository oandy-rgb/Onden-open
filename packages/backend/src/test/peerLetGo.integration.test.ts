// 「改回連著伺服器」 on a device (services/peerLetGo.ts; docs/architecture/proposals/device-mode-choice-2026-12-24.md §3): the device leaves the server's list only
// when nothing it has is missing there, and only with the owner's password of the server. Each case here ends in `removed` or in nothing erasable. The server is
// a small HTTP server of the test; the exchange's outcome and the media round are stood in (their own tests: peerExchange, mediaSyncPieces), the device's `hub`
// row and what it counts as unsent are real. What the server holds of earlier versions: peerExchange.integration.test.ts.
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { createNote } from "../services/noteCreate.js";
import { HISTORY_LABEL } from "../spine/historyLayer.js";
import { CARRIED_LABELS } from "../spine/stampedMerge/index.js";
import { localNodeId } from "../spine/stamps.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";

/** What the stood-in exchange and media round answer. */
const world = vi.hoisted(() => ({
  outcome: null as unknown, centreHas: {} as Record<string, unknown>, exchanges: 0, scheduled: null as unknown,
  media: { pending: 0, differing: 0, lastError: null as string | null },
}));
vi.mock("../services/peerJoin.js", async (original) => ({
  ...await original<typeof import("../services/peerJoin.js")>(),
  exchangeHearingCentre: async () => { world.exchanges++; return { outcome: world.outcome, centreHas: world.centreHas }; },
}));
// the schedule's exchange, gone through: its outcome is noted on the row by the real record
vi.mock("../services/peerExchange.js", async (original) => ({
  ...await original<typeof import("../services/peerExchange.js")>(),
  exchangeWithHub: async (ws: string, link: { records: { note(ws: string, outcome: unknown): Promise<void> } }) => {
    const outcome = world.scheduled ?? { done: true, centreHolds: {}, pulled: { stored: 0, advanced: {} }, pushed: { stored: 0, advanced: {} } };
    await link.records.note(ws, outcome);
    return outcome;
  },
}));
vi.mock("../services/mediaReplication.js", async (original) => ({
  ...await original<typeof import("../services/mediaReplication.js")>(),
  syncMediaWithHub: async () => ({}),
  mediaSyncStatus: () => ({ ...world.media, checkedAt: new Date(Date.now() + 1).toISOString() }),
}));

const { checkLetGo, letCopyGo } = await import("../services/peerLetGo.js");
const { hubScheduleDeps } = await import("../services/peerJoin.js");
const { hubSyncOf } = await import("../services/peerSchedule.js");
const { straight } = await import("../services/peerSteps.js");

const PASSWORD = "the right password";
/** The fake server: this device is on its list until removed. `lose`: it removes and the answer does not arrive; `drop`: the removal is cut off before the
 *  server removes anything. `asked`: which paths were asked, in order. */
const centre = { node: randomUUID(), removed: false, lose: false, drop: false, down: false, unlisted: false, halfAnswer: false, forgot: false, asked: [] as string[] };
let server: Server;
let hubUrl = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; });
    req.on("end", () => {
      const say = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      centre.asked.push(req.url ?? "");
      if (centre.down) return say(502, "gone");
      if (req.url === "/api/peer/node") return say(200, { node: centre.node });
      if (centre.forgot) return say(401, { error: "unauthorized" });
      if (centre.removed) return say(401, { error: "peer_revoked" });
      if (req.url === "/api/peer/owner-devices") return say(200, { devices: centre.unlisted ? [{ id: "other" }] : [{ id: "other" }, { id: "this", self: true }] });
      if (req.url !== "/api/peer/owner-devices/this/remove") return say(404, { error: "not_found" });
      if ((JSON.parse(text) as { password: string }).password !== PASSWORD) return say(403, { error: "fresh_proof_wrong_password" });
      if (centre.drop) return res.destroy();
      centre.removed = true;
      if (centre.lose) return res.destroy();
      // the head of the answer arrives, its body never does
      if (centre.halfAnswer) { res.writeHead(200, { "content-type": "application/json" }); res.flushHeaders(); return void setTimeout(() => res.destroy(), 20); }
      return say(200, { removed: true });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hubUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let owner: ActorCtx;
let ws = "";
let ownerBefore: string | null = null;
beforeAll(async () => {
  if (!isTestDatabase()) return;
  ws = await getWorkspaceId();
  ownerBefore = (await q<{ owner_actor_id: string | null }>(`SELECT owner_actor_id FROM workspaces WHERE id = $1`, [ws])).rows[0]!.owner_actor_id;
  owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  await setWorkspaceOwner(ws, owner.id);
});
afterAll(async () => { if (isTestDatabase()) await setWorkspaceOwner(ws, ownerBefore); });

let switchWas: string | undefined;
/** Joined, everything sent: the server holds every write made here (`sent()` says so again after a later write). */
beforeEach(async () => {
  if (!isTestDatabase()) return;
  switchWas = process.env.ONDEN_PEER_TRANSPORT;
  process.env.ONDEN_PEER_TRANSPORT = "1";
  Object.assign(centre, { removed: false, lose: false, drop: false, down: false, unlisted: false, halfAnswer: false, forgot: false, asked: [] });
  Object.assign(world, { outcome: { done: true }, centreHas: {}, exchanges: 0, scheduled: null, media: { pending: 0, differing: 0, lastError: null } });
  const own = await localNodeId();
  await q(`INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
           VALUES ($1, 'hub', $2, $3, 'server', 'server', $4, 'ondp_test', 1, $2)`, [ws, centre.node, own, hubUrl]);
  await sent();
});
afterEach(async () => {
  if (!isTestDatabase()) return;
  if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
  await q(`DELETE FROM sync_peers`);
});

async function sent(): Promise<void> {
  const own = await localNodeId();
  // as an exchange that went through leaves it: every label a bundle carries held up to this node's last write (other tests of this database may have left
  // stamps of a label no bundle carries, `content_nodes.collection_views`)
  const cut = Number((await q<{ seq: string }>(`SELECT COALESCE(max(seq), 0)::text AS seq FROM (
    SELECT seq FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 UNION ALL SELECT seq FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2) s`, [ws, own])).rows[0]!.seq);
  // (the earlier versions too, those other tests of this database left among them)
  const versions = (await q<{ seq: string }>(`SELECT COALESCE(max(seq), 0)::text AS seq FROM note_version_positions WHERE workspace_id = $1 AND origin = $2`, [ws, own])).rows[0]!;
  world.centreHas = { [HISTORY_LABEL]: { [own]: Number(versions.seq) } };
  await q(`UPDATE sync_peers SET last_peer_have = $1 WHERE peer_role = 'hub'`, [JSON.stringify(Object.fromEntries(CARRIED_LABELS.map((label) => [label, { [own]: cut }])))]);
}
/** A write made here after the last exchange. */
const write = () => q(`INSERT INTO spaces (workspace_id, name, kind) VALUES ($1, $2, 'shared')`, [ws, `let go ${randomUUID()}`]);
const marked = async () => (await q<{ at: Date | null }>(`SELECT letting_go_at AS at FROM sync_peers WHERE peer_role = 'hub'`)).rows[0]!.at !== null;
const codeOf = (promise: Promise<unknown>) => promise.then((value) => JSON.stringify(value), (error: { code?: string; name?: string }) => error.code ?? error.name);
const remove = (password = PASSWORD) => letCopyGo(owner, password, straight);

describe.skipIf(!isTestDatabase())("letting a device's copy go", () => {
  it("everything on the server and the right password: checked twice over, removed from the list, and the row says so", async () => {
    expect(await checkLetGo(owner, straight)).toEqual({ state: "ready" });
    expect(centre.removed).toBe(false);
    expect(await remove()).toEqual({ state: "removed" });
    expect(centre.removed).toBe(true);
    expect(await marked()).toBe(true);
    // one sends, one hears what the server then holds; for the check and again for the removal
    expect(world.exchanges).toBe(4);
  });

  it("something not sent: nothing is removed", async () => {
    await write();
    expect(await remove()).toMatchObject({ state: "left", left: { unsent: expect.any(Number) } });
    expect(centre.removed).toBe(false);
  });

  it("an earlier version of a note the server does not hold: nothing is removed, though every row is there", async () => {
    const heldBefore = world.centreHas;
    await createNote({ actor: owner, workspaceId: ws, title: `let go ${randomUUID()}`, markdown: "kept in its history", event: { uiContext: "test" } });
    await sent();
    const heldNow = world.centreHas;
    world.centreHas = heldBefore;
    expect(await remove()).toMatchObject({ state: "left", left: { unsent: 0, versions: 1 } });
    expect(centre.removed).toBe(false);
    world.centreHas = heldNow;
    expect(await remove()).toEqual({ state: "removed" });
  });

  it("an attachment that did not copy, one that differs, or a media round that failed: nothing is removed", async () => {
    for (const media of [{ pending: 1, differing: 0, lastError: null }, { pending: 0, differing: 1, lastError: null }]) {
      world.media = media;
      expect(await remove()).toMatchObject({ state: "left", left: { attachments: media.pending, differing: media.differing } });
    }
    world.media = { pending: 0, differing: 0, lastError: "media manifest 500" };
    expect(await remove()).toEqual({ state: "refused", code: "peer_unreachable" });
    expect(centre.removed).toBe(false);
  });

  it("the server cannot be reached, at the exchange or at the removal: nothing is erasable", async () => {
    world.outcome = { done: false, step: "have", code: "peer_unreachable" };
    expect(await remove()).toEqual({ state: "refused", code: "peer_unreachable" });
    world.outcome = { done: true };
    centre.down = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    expect(centre.removed).toBe(false);
  });

  it("a wrong password removes nothing, and the device goes on syncing as before", async () => {
    expect(await codeOf(remove("not it"))).toBe("fresh_proof_wrong_password");
    expect(centre.removed).toBe(false);
    expect(await marked()).toBe(false);
  });

  it("the answer to the removal is lost: asking again finds the device gone and lets the copy go, and a later exchange does not write over that", async () => {
    centre.lose = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    expect(await marked()).toBe(true);
    await hubScheduleDeps.noteFault();
    expect(await marked()).toBe(true);
    // the schedule goes on asking, and the row says why the last exchange failed (not that a removal was asked)
    const row = (await hubScheduleDeps.readRow())!;
    expect([hubSyncOf(row).standing, hubSyncOf(row).refusal, row.next_try_at !== null]).toEqual(["retrying", "peer_unreachable", true]);
    world.outcome = { done: false, step: "have", code: "peer_revoked" };
    expect(await remove()).toEqual({ state: "removed" });
  });

  it("written here after the lost answer: not erasable, and no longer marked", async () => {
    centre.lose = true;
    await codeOf(remove());
    await write();
    world.outcome = { done: false, step: "have", code: "unauthorized" };
    expect(await remove()).toEqual({ state: "refused", code: "unauthorized" });
    expect(await marked()).toBe(false);
  });

  it("the removal never reached the server: an exchange that goes through calls the letting go off", async () => {
    await q(`UPDATE sync_peers SET letting_go_at = now() WHERE peer_role = 'hub'`);
    await hubScheduleDeps.exchange();
    expect(await marked()).toBe(false);
  });

  it("a server that is another node than the one paired with proves nothing about what it holds", async () => {
    centre.removed = true;
    const paired = centre.node;
    centre.node = randomUUID();
    expect(await codeOf(remove())).toBe("peer_hub_changed");
    expect(await marked()).toBe(false);
    centre.node = paired;
  });

  it("the removal is cut off before the server removes anything, then the server is restored from a backup that still takes this device: nothing is erased", async () => {
    centre.drop = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    expect(centre.removed).toBe(false);
    // restored: a new node id (every restore renews it), the credential and the password still taken, the exchange refused as restored
    const paired = centre.node;
    centre.node = randomUUID();
    centre.drop = false;
    world.outcome = { done: false, step: "have", code: "peer_hub_restored" };
    world.exchanges = 0;
    expect(await checkLetGo(owner, straight)).toEqual({ state: "refused", code: "peer_hub_changed" });
    // asked again from the start: the exchange itself finds the server restored
    expect(await remove()).toEqual({ state: "refused", code: "peer_hub_restored" });
    expect(centre.removed).toBe(false);
    expect(await marked()).toBe(false);
    centre.node = paired;
  });

  it("the removal went through and only its answer was lost, the server still the same one: asking again still lets the copy go", async () => {
    centre.lose = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    expect(centre.removed).toBe(true);
    world.outcome = { done: false, step: "have", code: "peer_revoked" };
    centre.asked = [];
    expect(await remove()).toEqual({ state: "removed" });
    // which server it is was asked before anything else
    expect(centre.asked[0]).toBe("/api/peer/node");
  });

  it("every removal asks first which server it is", async () => {
    expect(await remove()).toEqual({ state: "removed" });
    expect(centre.asked.slice(0, 2)).toEqual(["/api/peer/node", "/api/peer/owner-devices"]);
  });

  it("an exchange refused because the server was restored calls the letting go off, and the refusal stays what the server said", async () => {
    await q(`UPDATE sync_peers SET letting_go_at = now() WHERE peer_role = 'hub'`);
    world.scheduled = { done: false, step: "have", code: "peer_hub_restored" };
    await hubScheduleDeps.exchange();
    expect(await marked()).toBe(false);
    expect((await q<{ code: string | null }>(`SELECT last_refusal_code AS code FROM sync_peers WHERE peer_role = 'hub'`)).rows[0]!.code).toBe("peer_hub_restored");
  });

  it("the server's list does not have this device among them: refused, nothing erasable, and not marked", async () => {
    centre.unlisted = true;
    expect(await codeOf(remove())).toBe("peer_hub_refused");
    expect(centre.removed).toBe(false);
    expect(await marked()).toBe(false);
  });

  it("the answer to the removal stops after its head: no refusal, the mark stays, and asking again lets the copy go", async () => {
    centre.halfAnswer = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    expect(await marked()).toBe(true);
    world.outcome = { done: false, step: "have", code: "peer_revoked" };
    expect(await remove()).toEqual({ state: "removed" });
  });

  it("the removal never arrived and the same node now does not know this device (put back to before the pairing): not removed, nothing erasable", async () => {
    centre.drop = true;
    expect(await codeOf(remove())).toBe("peer_unreachable");
    centre.drop = false;
    centre.forgot = true;
    world.outcome = { done: false, step: "have", code: "unauthorized" };
    expect(await remove()).toEqual({ state: "refused", code: "unauthorized" });
    expect(centre.removed).toBe(false);
  });

  it("only the owner may ask", async () => {
    const other = await persistActor(ws, { id: "", name: "Other", role: "editor", type: "human" });
    await expect(checkLetGo(other, straight)).rejects.toThrow();
    expect(world.exchanges).toBe(0);
  });
});
