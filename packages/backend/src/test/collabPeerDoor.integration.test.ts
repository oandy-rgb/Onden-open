// The device door into live editing (/api/peer/collab, ONDEN_PEER_COLLAB=1), through the assembled app with a device credential: what it lets a joined device
// do, that nothing else opens to that credential, and everything that must stop it (removal, a second person, a stale turn code, another editor's id).
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame, CollabJoin } from "@onden/contract";
import { pool, q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { removeMyDevice } from "../services/peerAdmission.js";
import { announceDeviceRevoked } from "../services/deviceRevoked.js";
import { withTxHookScope } from "../spine/txHooks.js";
import { localNodeId } from "../spine/stamps.js";
import { collabRooms } from "../modules/collab/rooms.js";
import { persistActor } from "./helpers/persistActor.js";
import { deleteWorkspaceActors, setWorkspaceOwner } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
vi.mock("../auth.js", () => ({
  auth: { handler: vi.fn(async () => new Response("noop", { status: 200 })), api: { getSession: vi.fn(async () => null) }, $context: Promise.resolve({ runMigrations: async () => {} }) },
  configuredSocialProviders: [],
}));
// A wait point inside a join, after the door's checks and before the editor is in the room: the note being read to make the room.
let whileTheRoomIsMade: (() => Promise<void>) | null = null;
vi.mock("../services/nodeReads.js", async (original) => {
  const real = await original<typeof import("../services/nodeReads.js")>();
  return { ...real, getLiveNodeRow: async (...args: Parameters<typeof real.getLiveNodeRow>) => {
    const step = whileTheRoomIsMade;
    whileTheRoomIsMade = null;
    await step?.();
    return real.getLiveNodeRow(...args);
  } };
});
process.env.ONDEN_REALTIME_COLLAB = "1";
process.env.ONDEN_PEER_COLLAB = "1";
process.env.ONDEN_PEER_TRANSPORT = "1";
const { app } = await import("../app.js");

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const code = () => randomBytes(32).toString("base64url");
// (the listeners are the routes', started once when the app is assembled: stopped only after both engines have run)
afterAll(async () => { collabRooms.stopListening(); await pool.end(); });

// every scenario with each merge engine a room may run (services/collabFlag.ts): what a device types is in that engine's own form
describe.skipIf(!isTestDb).each(["ot", "eg-walker"] as const)("a device joins a live-editing room (engine %s)", (engine) => {
  let owner: ActorCtx;
  let note = "";
  type Device = { id: string; node: string; credential: string; turn: string | null };

  async function device(opts: { joined?: boolean } = {}): Promise<Device> {
    const credential = `ondp_${code()}`;
    const node = randomUUID();
    const joined = opts.joined ?? true;
    const id = (await q<{ id: string }>(
      `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, credential_used_at, joined_cut, joined_from)
       VALUES ($1, 'device', $2, $3, 'Laptop', 'desktop', $4, now(), $5, $6) RETURNING id`,
      [WS, node, await localNodeId(), sha256(credential), joined ? 1 : null, joined ? node : null])).rows[0]!.id;
    return { id, node, credential, turn: null };
  }
  const send = (d: Device, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/peer/collab/notes/${note}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${d.credential}`, "content-type": "application/json", ...(d.turn ? { "X-Onden-Peer-Turn": d.turn } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  async function join(d: Device): Promise<CollabJoin> {
    const next = code();
    const res = await send(d, "/join", { turn: d.turn, next, engines });
    expect(res.status).toBe(200);
    d.turn = next;
    return (await res.json()) as CollabJoin;
  }
  const engines = engine === "ot" ? [] : [engine];
  /** One insertion as editor `a` sends it; `nth`: how many it has sent with this one (engine B numbers them). */
  const typed = (a: CollabJoin, len: number, at: number, text: string, nth = 1) => [{ changes: engine === "ot"
    ? ChangeSet.of({ from: at, insert: text }, len).toJSON()
    : { id: `${a.client_id}:${nth}`, parents: nth === 1 ? [] : [`${a.client_id}:${nth - 1}`], ops: [[at, 0, text]] } }];
  const codeIn = async (res: Response) => ((await res.json()) as { error?: string; code?: string });
  /** Everything the stream says until it ends (or two seconds pass). */
  async function framesUntilEnd(res: Response): Promise<{ frames: CollabFrame[]; ended: boolean }> {
    const reader = res.body!.getReader();
    let text = "";
    let ended = false;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now()))]);
      if (!chunk) break;
      if (chunk.done) { ended = true; break; }
      text += new TextDecoder().decode(chunk.value);
    }
    void reader.cancel().catch(() => {});
    return { ended, frames: text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as CollabFrame) };
  }

  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Collab door', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "Owner", role: "admin", type: "human" });
    await setWorkspaceOwner(WS, owner.id);
    collabRooms.timing.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
  });
  beforeEach(async () => {
    vi.stubEnv("ONDEN_COLLAB_ENGINE", engine);
    note = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Door note',$2,'hello') RETURNING id::text`, [WS, randomUUID()])).rows[0]!.id;
  });
  afterEach(async () => { vi.unstubAllEnvs(); collabRooms.closeAll(); await collabRooms.reactionsSettled(); await q(`DELETE FROM sync_peers WHERE workspace_id = $1`, [WS]); });
  afterAll(async () => {
    if (!WS) return;
    await setWorkspaceOwner(WS, null);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [WS]);
    await deleteWorkspaceActors(WS);
  });

  it("types, seals, and is told what the note holds; the save is recorded as that device's", async () => {
    const d = await device();
    const a = await join(d);
    expect(a.doc).toBe("hello");
    expect((await send(d, "/updates", { client_id: a.client_id, version: a.version, updates: typed(a, 5, 5, " there") })).status).toBe(200);
    const sealed = await send(d, "/seal", { client_id: a.client_id });
    expect(await sealed.json()).toEqual({ sealed: true, markdown: "hello there" });
    expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown).toBe("hello there");
    const events = await q<{ device_id: string; actor_id: string }>(`SELECT device_id, actor_id FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED'`, [note]);
    expect(events.rows).toEqual([{ device_id: d.node, actor_id: owner.id }]);
    // nothing sent afterwards is taken, and asking again (the answer was lost) says the same
    expect((await send(d, "/updates", { client_id: a.client_id, version: a.version + 1, updates: typed(a, 11, 0, "x", 2) })).status).toBe(409);
    const late = await send(d, "/handback", { client_id: a.client_id, version: a.version + 1, updates: typed(a, 11, 0, "x", 2) });
    expect(await late.json()).toEqual({ stored: false });
    expect(await (await send(d, "/seal", { client_id: a.client_id })).json()).toEqual({ sealed: true, markdown: "hello there" });
  });

  it("opens nothing else: ordinary routes still answer 401 to a device's credential", async () => {
    const d = await device();
    for (const [method, path] of [["POST", `/api/collab/notes/${note}/join`], ["GET", `/api/nodes/${note}`], ["GET", "/api/bootstrap"]] as const) {
      const res = await app.request(path, { method, headers: { authorization: `Bearer ${d.credential}` } });
      expect([path, res.status]).toEqual([path, 401]);
    }
    // and the door itself takes no one without a device's credential
    expect((await app.request(`/api/peer/collab/notes/${note}/join`, { method: "POST" })).status).toBe(401);
  });

  it("removing the device closes its stream at once, keeps everyone else, and refuses what follows", async () => {
    const d = await device();
    const a = await join(d);
    const other = await device();
    const b = await join(other);
    const stream = await send(d, `/stream?client_id=${a.client_id}`);
    expect(stream.status).toBe(200);
    const reading = framesUntilEnd(stream);
    await removeMyDevice(owner, d.id);
    const { frames, ended } = await reading;
    expect(frames.at(-1)).toEqual({ kind: "closed", reason: "removed" });
    expect(ended).toBe(true);
    expect((await send(d, "/updates", { client_id: a.client_id, version: a.version, updates: typed(a, 5, 0, "x") })).status).toBe(401);
    expect(collabRooms.roomOf(WS, note)!.memberIds()).toEqual([b.client_id]);
  });

  it("an editor belongs to the device that joined it", async () => {
    const d = await device();
    const a = await join(d);
    const other = await device();
    await join(other);
    expect((await send(other, "/updates", { client_id: a.client_id, version: a.version, updates: typed(a, 5, 0, "x") })).status).toBe(403);
    expect((await send(other, "/seal", { client_id: a.client_id })).status).toBe(403);
  });

  it("asks for the current turn code, and takes a wrong one at join as a copy", async () => {
    const d = await device();
    const a = await join(d);
    const stale = { ...d, turn: code() };
    const res = await send(stale, "/updates", { client_id: a.client_id, version: a.version, updates: typed(a, 5, 0, "x") });
    expect([res.status, (await codeIn(res)).error]).toEqual([409, "peer_turn_stale"]);
    // only refused: the device itself goes on
    expect((await send(d, "/cursor", { client_id: a.client_id, version: a.version, anchor: 0, head: 0 })).status).toBe(200);
    expect((await send(stale, "/join", { turn: stale.turn, next: code(), engines })).status).toBe(409);
    expect((await q<{ seen: boolean }>(`SELECT clone_suspected_at IS NOT NULL AS seen FROM sync_peers WHERE id = $1`, [d.id])).rows[0]!.seen).toBe(true);
    expect((await send(d, "/cursor", { client_id: a.client_id, version: a.version, anchor: 0, head: 0 })).status).toBe(409);
  });

  it("refuses a device that has not finished joining", async () => {
    const d = await device({ joined: false });
    const res = await send(d, "/join", { turn: null, next: code() });
    expect([res.status, (await codeIn(res)).error]).toEqual([409, "peer_assumption_not_joined"]);
  });

  it("stops when a second person is in the workspace, at the door and for who is inside", async () => {
    const d = await device();
    const a = await join(d);
    const second = await persistActor(WS, { id: "", name: "Second", role: "editor", type: "human" });
    try {
      const res = await send(d, "/updates", { client_id: a.client_id, version: a.version, updates: typed(a, 5, 0, "x") });
      expect([res.status, (await codeIn(res)).error]).toEqual([409, "peer_assumption_members"]);
      const entry = collabRooms.entryOf(WS, note)!;
      entry.recheckedAt = 0;
      await collabRooms.recheck(entry, note);
      expect(entry.room.memberIds()).toEqual([]);
    } finally {
      await q(`DELETE FROM space_members WHERE actor_id = $1`, [second.id]);
      await q(`DELETE FROM actors WHERE id = $1`, [second.id]);
      // the space made for them stays behind, and the owner does not read it
      await q(`DELETE FROM spaces WHERE workspace_id = $1 AND kind = 'personal' AND NOT EXISTS (SELECT 1 FROM space_members m WHERE m.space_id = spaces.id)`, [WS]);
    }
  });

  it("opens no note of another workspace", async () => {
    const d = await device();
    const elsewhere = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Elsewhere', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    const own = note;
    note = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Theirs',$2,'secret') RETURNING id::text`, [elsewhere, randomUUID()])).rows[0]!.id;
    try {
      const res = await send(d, "/join", { turn: null, next: code() });
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("secret");
    } finally {
      await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [elsewhere]);
      note = own;
    }
  });

  it("a device removed while it is joining is not let in", async () => {
    const d = await device();
    whileTheRoomIsMade = async () => { await removeMyDevice(owner, d.id); };
    const res = await send(d, "/join", { turn: null, next: code() });
    expect(res.status).not.toBe(200);
    expect(collabRooms.roomOf(WS, note)?.memberIds() ?? []).toEqual([]);
  });

  it("a removal announced before any room exists still empties the one joined before it commits", async () => {
    const d = await device();
    let commit = () => {};
    const removal = withTxHookScope(async () => {
      announceDeviceRevoked(WS, d.node);
      await new Promise<void>((resolve) => { commit = resolve; });
    });
    await join(d);
    commit();
    await removal;
    expect(collabRooms.roomOf(WS, note)!.memberIds()).toEqual([]);
  });

  it("a join refused for the note leaves the turn code as it was", async () => {
    const d = await device();
    const real = note;
    note = "00000000-0000-4000-8000-000000000000";
    expect((await send(d, "/join", { turn: null, next: code() })).status).toBe(404);
    note = real;
    await join(d);
  });

  it("a join refused for the turn code leaves no one in the room", async () => {
    const d = await device();
    await join(d);
    const other = await device();
    other.turn = code();
    expect((await send(other, "/join", { turn: other.turn, next: code() })).status).toBe(409);
    expect(collabRooms.roomOf(WS, note)!.memberIds()).toHaveLength(1);
  });

  it("refuses a device whose page does not follow the room's engine, and leaves its turn code as it was", async () => {
    vi.stubEnv("ONDEN_COLLAB_ENGINE", "eg-walker");
    const d = await device();
    const res = await send(d, "/join", { turn: d.turn, next: code() });
    expect([res.status, (await codeIn(res)).error]).toEqual([409, "collab_engine"]);
    expect(collabRooms.roomOf(WS, note)!.memberIds()).toEqual([]);
    // the same code as before still joins
    const again = await send(d, "/join", { turn: d.turn, next: code(), engines: ["eg-walker"] });
    expect([again.status, ((await again.json()) as CollabJoin).doc]).toEqual([200, "hello"]);
  });
});
