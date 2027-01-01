// Pairing a device with the centre (transport batch 8; docs/architecture/proposals/own-node-transport-2026-11-22.md §3.1, §3.8, row 8 of §6), through the
// real assembled app: who may call each /api/peer route, that a device credential is refused on every other route, and the properties of pairing (a
// photographed QR code collects nothing; a lost collect answer is collected again, a used credential is not; another request's six digits cannot be
// confirmed; a request runs out after 10 minutes; A6 refuses when it does not hold, naming what is missing), each refusal leaving the database as it was. The device's half over
// HTTP with two processes is peerJoinTwoProcess.integration.test.ts.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { pool, q, withTransaction } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { newNote, newPerson, newWorkspace, standardWorld } from "./helpers/sessionWorld.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { seedQ } from "./helpers/seedQ.js";
import { listMigrations } from "../dbMigrations.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { ticketWithoutEvidence } from "./helpers/freshProofTicket.js";
import { mountedRoutes } from "./helpers/appRoutes.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { openTemporarySession } from "../services/participantSessions.js";
import { createToken } from "../services/agentTokens.js";
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { pairingCode } from "../services/peerAdmission.js";
import { removeActor } from "../services/actors.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { localNodeId } from "../spine/stamps.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_MEDIA_REQUEST_BYTES } from "@onden/markdown";
import { diskMediaFiles, mediaFiles, useMediaFiles } from "../services/mediaFiles.js";

// how often a body or an attribute is read for media names: a request that finds the workspace unchanged reads none (services/workspaceMedia.ts)
const scanned = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@onden/markdown", async (original) => {
  const real = await original<typeof import("@onden/markdown")>();
  return { ...real, mediaRefs: (text: string) => { scanned.calls++; return real.mediaRefs(text); } };
});

registerShippedModules();

class Rollback extends Error {}

// A hook between the device's gate and the read (the first A1 check is behind, the read with its own A1 check ahead): a test sets `afterSpend` to change the
// database in exactly that gap. Unset, the stream is the product's own.
const snapshotGap = vi.hoisted(() => ({ afterSpend: null as null | (() => Promise<void>) }));
vi.mock("../services/stampedSnapshotStream.js", async (original) => {
  const real = await original<typeof import("../services/stampedSnapshotStream.js")>();
  const exportSnapshotStream: typeof real.exportSnapshotStream = (actor, workspaceId, gate) => real.exportSnapshotStream(actor, workspaceId, {
    ...gate,
    spend: async () => {
      await gate.spend();
      const gap = snapshotGap.afterSpend;
      snapshotGap.afterSpend = null;
      if (gap) await gap();
    },
  });
  return { ...real, exportSnapshotStream };
});

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
let signedInAs: string | null = null;
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => signedInAs ? { user: { id: signedInAs, name: "Person", email: `${signedInAs}@peers.test` } } : null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
  configuredSocialProviders: [],
}));
// this process's backend is a centre AND a desktop device (the join screen's routes are mounted only on a desktop's backend, decided when routes/peer.ts
// is loaded), so one route matrix covers both; that a server has no join-screen routes is asserted in writePermissionMatrix.integration.test.ts
process.env.ONDEN_DESKTOP_DATA_DIR = "/a/desktop/that/is/not/there";
// Live editing (modules/collab) is mounted only when the server starts with it on: on here, so its routes are swept like every other.
process.env.ONDEN_REALTIME_COLLAB = "1";
const { app } = await import("../app.js");

type World = Awaited<ReturnType<typeof standardWorld>>;
let w: World;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

type Who = { cookie: string } | { bearer: string } | { nobody: true };
type Init = { method?: string; body?: unknown; headers?: Record<string, string> };
async function call(path: string, who: Who, init: Init = {}) {
  signedInAs = "cookie" in who ? who.cookie : null;
  try {
    const res = await app.request(path, {
      method: init.method ?? "GET",
      headers: { ...("bearer" in who ? { authorization: `Bearer ${who.bearer}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* a stream of lines, or nothing */ }
    return { status: res.status, text, json };
  } finally { signedInAs = null; }
}
const nobody: Who = { nobody: true };
const owner = (): Who => ({ cookie: w.owner.ext });

/** Everything pairing writes, read back whole: a refusal must leave each of these exactly as it was. */
async function pairingState() {
  const rows = async (sql: string) => JSON.stringify((await q(sql, [ownWorkspace])).rows);
  return {
    requests: await rows(`SELECT * FROM sync_peer_requests WHERE workspace_id = $1 ORDER BY id`),
    peers: await rows(`SELECT * FROM sync_peers WHERE workspace_id = $1 ORDER BY id`),
    origins: await rows(`SELECT * FROM sync_origins WHERE workspace_id = $1 ORDER BY origin`),
    tickets: JSON.stringify((await q(`SELECT ticket_hash, used_at FROM fresh_proofs ORDER BY ticket_hash`)).rows),
  };
}

type Device = { node: string; secret: string; secretHash: string; requestId: string };
type State = Awaited<ReturnType<typeof pairingState>>;
/** The state with the count of wrong digits left out of every request: the one column a wrong number may change. */
const withoutAttempts = (s: State) => ({ ...s, tickets: "", requests: JSON.stringify((JSON.parse(s.requests) as Array<Record<string, unknown>>).map(({ wrong_codes: _, ...rest }) => rest)) });
const attemptsOf = (s: State, requestId: string) => (JSON.parse(s.requests) as Array<{ id: string; wrong_codes: number }>).find((r) => r.id === requestId)?.wrong_codes;
async function askToPair(name = "辦公室的筆電", headers: Record<string, string> = {}, node: string = randomUUID()): Promise<Device> {
  const secret = randomBytes(32).toString("base64url");
  const res = await call("/api/peer/pair/request", nobody, { method: "POST", body: { node, kind: "desktop", name, secretHash: sha256(secret) }, headers });
  expect(res.status, res.text).toBe(200);
  return { node, secret, secretHash: sha256(secret), requestId: res.json.requestId };
}
async function confirm(device: Device, code = pairingCode(device.requestId, device.secretHash)) {
  const ticket = await ticketWithoutEvidence(w.owner.ctx, "admit_node");
  return call(`/api/peer/pair/${device.requestId}/confirm`, owner(), { method: "POST", body: { code }, headers: { "x-onden-fresh-proof": ticket } });
}
const collect = (device: Pick<Device, "requestId" | "secret">) => call("/api/peer/pair/collect", nobody, { method: "POST", body: { requestId: device.requestId, secret: device.secret } });
/** A device the owner added, with the credential it collected. */
async function addedDevice(name?: string): Promise<Device & { credential: string }> {
  const device = await askToPair(name);
  expect((await confirm(device)).status).toBe(200);
  const got = await collect(device);
  expect(got.status, got.text).toBe(200);
  return { ...device, credential: got.json.credential };
}
/** The snapshot a device reads, and its cut (the hello line). */
async function readSnapshot(credential: string) {
  const res = await call("/api/peer/snapshot", { bearer: credential });
  const lines = res.text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; cut?: number });
  return { status: res.status, lines, cut: lines[0]?.kind === "hello" ? lines[0].cut! : null, json: res.json };
}

const setSwitch = (on: boolean) => { process.env.ONDEN_PEER_TRANSPORT = on ? "1" : "0"; }; // unset now means on, so "off" is written out
/** Runs `body` on a centre whose stamp trigger on node_edges is gone, so A6 (spine/carriedTables.ts) does not hold; the trigger is put back after, whatever `body` does. */
async function withA6Broken<T>(body: () => Promise<T>): Promise<T> {
  const def = (await q<{ def: string }>(`SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgname = 'node_edges_sync_stamp_insert' AND tgrelid = 'node_edges'::regclass`)).rows[0]!.def;
  await q(`DROP TRIGGER node_edges_sync_stamp_insert ON node_edges`);
  try { return await body(); } finally { await q(def); }
}

describe.skipIf(!isTestDatabase())("pairing a device (transport batch 8)", () => {
  beforeAll(async () => {
    w = await standardWorld("peers");
    ownWorkspace = w.ws;
    await localNodeId(); // the world's writes gave this database its node id
    // a centre whose node id was renewed at its last restore (or never restored): a kept-id mark of ANY workspace refuses every pairing here
    // (assertIdRenewed reads the whole table), and another file of the same run may have left one in this shared database
    await q(`DELETE FROM sync_restore_kept_node_id`);
  });
  beforeEach(async () => {
    setSwitch(true);
    await q(`DELETE FROM sync_peer_requests WHERE workspace_id = $1`, [ownWorkspace]);
  });
  afterEach(() => { delete process.env.ONDEN_PEER_TRANSPORT; });
  afterAll(async () => { delete process.env.ONDEN_DESKTOP_DATA_DIR; await pool.end(); });

  it("with the switch off no /api/peer route answers: 404 for the owner, 401 for anyone else, a device credential is refused, and nothing is written", async () => {
    const device = await addedDevice("before the switch went off");
    setSwitch(false);
    const before = await pairingState();
    const peerRoutes = mountedRoutes(app, (m) => m !== "ALL").filter((r) => r.path.startsWith("/api/peer/"));
    expect(peerRoutes.length).toBeGreaterThanOrEqual(18);
    for (const r of peerRoutes) {
      const path = r.path.replace(/:[A-Za-z_]+/g, device.requestId);
      const body = r.method === "GET" ? undefined : {};
      expect((await call(path, owner(), { method: r.method, body })).status, `${r.method} ${path} as the owner`).toBe(404);
      expect((await call(path, nobody, { method: r.method, body })).status, `${r.method} ${path} anonymous`).toBe(401);
      expect((await call(path, { bearer: device.credential }, { method: r.method, body })).status, `${r.method} ${path} with a device credential`).toBe(401);
    }
    expect(await pairingState()).toEqual(before);
  });

  describe("the route matrix: every kind of credential against every route", () => {
    it("only the allowed pairs get past the door; a device credential on every ordinary route is 401; the database is unchanged by every refusal", async () => {
      const device = await addedDevice("matrix");
      const revoked = await addedDevice("removed");
      await q(`UPDATE sync_peers SET revoked_at = now() WHERE peer_node = $1`, [revoked.node]);
      const agent = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1, 'An AI', 'agent') RETURNING id::text`, [ownWorkspace])).rows[0]!.id;
      const token = (await createToken(agent, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext;
      const session = (await openTemporarySession(w.owner.ctx, ownWorkspace, { spaces: [{ spaceId: w.spaceA, permission: "edit" }] }, await ticketWithoutEvidence(w.owner.ctx, "open_session"))).credential;
      const pending = await askToPair("pending");
      const credentials: Record<string, Who> = {
        anonymous: nobody, owner: owner(), member: { cookie: w.member.ext }, "AI token": { bearer: token }, "temporary session": { bearer: session },
        "device credential": { bearer: device.credential }, "removed device": { bearer: revoked.credential }, "made-up bearer": { bearer: `ondp_${randomBytes(32).toString("base64url")}` },
      };
      // what gets past the door (anything but 401 and 403): the two public steps for anyone but an AI token (confined to /api/mcp) and a temporary session
      // (a person's rule refuses it), the owner's page for the owner, a device's routes (the snapshot, joined, and the exchange's five) for a device
      const allowed: Record<string, string[]> = {
        "POST /api/peer/pair/request": ["anonymous", "owner", "member", "device credential"],
        "POST /api/peer/pair/collect": ["anonymous", "owner", "member", "device credential"],
        "GET /api/peer/pair/:requestId": ["owner"],
        "POST /api/peer/pair/:requestId/confirm": ["owner"],
        "GET /api/peer/snapshot": ["device credential"],
        "POST /api/peer/joined": ["device credential"],
        "POST /api/peer/have": ["device credential"], "POST /api/peer/pull": ["device credential"], "POST /api/peer/push": ["device credential"],
        // history batch 4: the drawing chunks a device asks for after a pull, and gives after a push, are the exchange's too
        "POST /api/peer/chunks": ["device credential"], "POST /api/peer/chunks/give": ["device credential"],
        "GET /api/peer/devices": ["owner"], "PATCH /api/peer/devices/:id": ["owner"], "DELETE /api/peer/devices/:id": ["owner"],
        "GET /api/peer/hub": ["owner"], "POST /api/peer/hub/pair": ["owner"], "POST /api/peer/hub/collect": ["owner"], "POST /api/peer/hub/join": ["owner"], "POST /api/peer/hub/cancel": ["owner"], "POST /api/peer/hub/exchange": ["owner"],
        // batch 10, second part: the centre's node id is public like the two pairing steps (§3.6: a device whose credential stopped working asks it); where the
        // jobs run is the owner's; joining again and the notes that differ are the desktop owner's (this database is no device: each refuses past the door)
        "GET /api/peer/node": ["anonymous", "owner", "member", "device credential"],
        "GET /api/peer/duty": ["owner"], "POST /api/peer/devices/:id/duty-back": ["owner"], "POST /api/peer/hub/duty": ["owner"], "POST /api/peer/hub/leave": ["owner"],
        "GET /api/peer/hub/differences": ["owner"], "GET /api/peer/hub/differences/:id": ["owner"], "POST /api/peer/hub/differences/:id/put-back": ["owner"], "POST /api/peer/hub/differences/done": ["owner"],
        // the owner's devices asked by one of them (local-node-account-mode §10, question 2): the list and removing one, with a device credential on the centre
        // (removing also needs the owner's password: a device nobody added is refused before it is checked); asked through this device by its owner
        "POST /api/peer/owner-devices": ["device credential"], "POST /api/peer/owner-devices/:id/remove": ["device credential"],
        "GET /api/peer/hub/devices": ["owner"], "POST /api/peer/hub/devices/:id/remove": ["owner"],
        // the attachment bytes of the workspace the exchange is about (services/workspaceMedia.ts), after the notes
        "POST /api/peer/media/manifest": ["device credential"], "GET /api/peer/media/:filename": ["device credential"], "PUT /api/peer/media/:filename": ["device credential"],
      };
      const peerRoutes = mountedRoutes(app, (m) => m !== "ALL").filter((r) => r.path.startsWith("/api/peer/"));
      expect(peerRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(allowed).sort());
      const before = await pairingState();
      const passed: string[] = [];
      for (const r of peerRoutes) {
        for (const [who, cred] of Object.entries(credentials)) {
          // bodies a route refuses (400, 404) once past the door, so no allowed pair writes anything: an empty pairing request, a wrong secret, digits for no request,
          // a cut never served; the hub routes of this database ask a server that is not there and refuse before they write
          const body = r.path.endsWith("/confirm") ? { code: "000000" } : r.path.endsWith("/joined") ? { cut: -1 } : r.path.endsWith("/hub/pair") ? { hubUrl: "ftp://nowhere", name: "x" }
            : r.path.startsWith("/api/peer/devices/") ? { name: "Renamed" } : r.path.endsWith("/devices/:id/remove") ? { password: "not the password" } : r.path.endsWith("/put-back") ? { shownNow: null } : r.path.endsWith("/hub/duty") ? { here: false } : {};
          // digits for a request nobody made: the owner is told it is unknown (past the door) and no attempt is counted on any request; a device nobody added
          // (the owner is told it is unknown: nothing renamed or removed)
          const path = r.path.replace(":requestId", r.path.endsWith("/confirm") ? randomUUID() : pending.requestId).replace(":id", randomUUID()).replace(":filename", `${randomBytes(16).toString("hex")}.png`);
          const res = r.path === "/api/peer/snapshot" && who === "device credential" ? { status: 200 } : await call(path, cred, { method: r.method, body: r.method === "GET" ? undefined : body });
          if (res.status !== 401 && res.status !== 403) passed.push(`${r.method} ${r.path} ${who}`);
        }
      }
      expect(passed.sort()).toEqual(Object.entries(allowed).flatMap(([route, whos]) => whos.map((who) => `${route} ${who}`)).sort());
      expect(await pairingState()).toEqual(before);

      // a device credential is not a person anywhere else: every mounted route outside /api/peer answers 401, before any of its own checks
      const statuses = new Map<string, number>();
      for (const r of mountedRoutes(app, (m) => m !== "ALL" && m !== "OPTIONS")) {
        if (r.path.startsWith("/api/peer/")) continue;
        const path = r.path.replace(/:[A-Za-z_]+(\{[^}]*\})?/g, randomUUID()).replace(/\*/g, "x");
        statuses.set(`${r.method} ${r.path}`, (await call(path, { bearer: device.credential }, { method: r.method, body: r.method === "GET" || r.method === "HEAD" ? undefined : {} })).status);
      }
      expect(statuses.size).toBeGreaterThan(150);
      expect([...statuses].filter(([, status]) => status !== 401)).toEqual([]);
      expect(await pairingState()).toEqual(before);
    });
  });

  /** The tests of the block it is called in run in a workspace whose owner is its only person: with another one, no snapshot is handed out (A2). */
  function ownerAlone(label: string) {
    let shared: { w: World; ws: string };
    beforeAll(async () => {
      shared = { w, ws: ownWorkspace };
      const ws = await newWorkspace(label);
      const alone = await newPerson(ws, "Owner");
      await setWorkspaceOwner(ws, alone.id);
      w = { ws, owner: alone, member: null as unknown as World["member"], spaceA: await makeSpace(ws, "space A", [{ id: alone.id, permission: "edit" }]), spaceB: "" };
      ownWorkspace = ws;
    });
    afterAll(() => { w = shared.w; ownWorkspace = shared.ws; });
  }

  describe("asking", () => {
    it("a request names a node, a kind, a name and the hash of a secret; anything else is refused and nothing is written", async () => {
      const before = await pairingState();
      const good = { node: randomUUID(), kind: "desktop", name: "筆電", secretHash: sha256("s") };
      for (const body of [{}, { ...good, node: "not-a-node" }, { ...good, node: good.node.toUpperCase() }, { ...good, kind: "phone" }, { ...good, name: "  " }, { ...good, name: "x".repeat(81) }, { ...good, secretHash: "abc" }, { ...good, extra: 1 }]) {
        const res = await call("/api/peer/pair/request", nobody, { method: "POST", body });
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      expect((await call("/api/peer/pair/request", nobody, { method: "POST", body: { ...good, node: await localNodeId() } })).json.error).toBe("peer_node_is_self");
      expect(await pairingState()).toEqual(before);
    });

    it("at most 3 requests wait at once, and one address makes at most 5 in 10 minutes; a refused one writes nothing", async () => {
      await askToPair("one"); await askToPair("two"); await askToPair("three");
      let before = await pairingState();
      const fourth = await call("/api/peer/pair/request", nobody, { method: "POST", body: { node: randomUUID(), kind: "desktop", name: "four", secretHash: sha256("x") } });
      expect([fourth.status, fourth.json.error]).toEqual([409, "peer_requests_full"]);
      expect(await pairingState()).toEqual(before);

      await q(`DELETE FROM sync_peer_requests WHERE workspace_id = $1`, [ownWorkspace]);
      const from = { "x-real-ip": "100.64.0.9" };
      for (let i = 0; i < 5; i++) {
        const d = await askToPair(`from one address ${i}`, from);
        await q(`UPDATE sync_peer_requests SET confirmed_at = now() WHERE id = $1`, [d.requestId]); // not open any more: only the per-address count is left to refuse
      }
      before = await pairingState();
      const sixth = await call("/api/peer/pair/request", nobody, { method: "POST", body: { node: randomUUID(), kind: "desktop", name: "six", secretHash: sha256("x") }, headers: from });
      expect([sixth.status, sixth.json.error]).toEqual([409, "peer_requests_full"]);
      expect(await pairingState()).toEqual(before);
      expect((await call("/api/peer/pair/request", nobody, { method: "POST", body: { node: randomUUID(), kind: "desktop", name: "other address", secretHash: sha256("x") }, headers: { "x-real-ip": "100.64.0.10" } })).status).toBe(200);
    });

    it("behind one proxy address a stranger's two requests leave the owner's device the third place", async () => {
      const proxy = { "x-real-ip": "203.0.113.7" };
      await askToPair("stranger one", proxy); await askToPair("stranger two", proxy);
      await askToPair("the owner's computer", proxy);
    });

    it("a device asking again replaces its own waiting request, and does not use up a second place", async () => {
      const at = { "x-real-ip": "100.64.0.30" };
      const node = randomUUID();
      const first = await askToPair("筆電", at, node);
      await askToPair("筆電", at, node);
      const again = await askToPair("筆電", at, node);
      expect((await call(`/api/peer/pair/${first.requestId}`, owner())).json.error).toBe("peer_request_expired");
      expect((await call(`/api/peer/pair/${again.requestId}`, owner())).status).toBe(200);
      // the two other places are still free
      await askToPair("另一台", at);
      expect((await call(`/api/peer/pair/${again.requestId}`, owner())).status).toBe(200);
      await askToPair("手機那台", { "x-real-ip": "100.64.0.31" });
    });

    it("with every place taken, a device whose own request holds one can still ask again", async () => {
      const at = { "x-real-ip": "100.64.0.40" };
      const node = randomUUID();
      await askToPair("筆電", at, node);
      await askToPair("stranger one", { "x-real-ip": "100.64.0.41" }); await askToPair("stranger two", { "x-real-ip": "100.64.0.42" });
      await askToPair("筆電", at, node);
    });

    it("a node id this centre knows already (an origin another node brought, or this centre's own id from before a restore) is refused (peer_node_known); nothing is written", async () => {
      for (const vouchedBy of [randomUUID(), "self-restore"]) {
        const node = randomUUID();
        await q(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, $3)`, [ownWorkspace, node, vouchedBy]);
        try {
          const before = await pairingState();
          const res = await call("/api/peer/pair/request", nobody, { method: "POST", body: { node, kind: "desktop", name: "筆電", secretHash: sha256("s") } });
          expect([res.status, res.json.error], vouchedBy).toEqual([409, "peer_node_known"]);
          expect(await pairingState()).toEqual(before);
        } finally {
          await q(`DELETE FROM sync_origins WHERE workspace_id = $1 AND origin = $2`, [ownWorkspace, node]);
        }
      }
    });

    it("a device confirmed before whose credential was never used asks again with its own id and is paired again in place", async () => {
      const first = await askToPair("asked first");
      expect((await confirm(first)).status).toBe(200);
      const again = await askToPair("asked again", {}, first.node);
      const res = await confirm(again);
      expect(res.status, res.text).toBe(200);
      const peers = (await q<{ name: string }>(`SELECT name FROM sync_peers WHERE workspace_id = $1 AND peer_node = $2`, [ownWorkspace, first.node])).rows;
      expect(peers).toEqual([{ name: "asked again" }]);
      expect((await collect(again)).status).toBe(200);
    });
  });

  describe("the owner's page", () => {
    it("shows the name and the kind, never the six digits (the owner reads them on the device and types them); only to the owner", async () => {
      const device = await askToPair();
      const shown = await call(`/api/peer/pair/${device.requestId}`, owner());
      expect(shown.status).toBe(200);
      expect(Object.keys(shown.json).sort()).toEqual(["expiresInSeconds", "kind", "madeSecondsAgo", "name", "rebuilt"]);
      expect(shown.json).toMatchObject({ name: "辦公室的筆電", kind: "desktop" });
      expect(shown.text).not.toContain(pairingCode(device.requestId, device.secretHash));
      expect(shown.text).not.toContain(device.node);
      expect(shown.json.expiresInSeconds).toBeGreaterThan(590);
      expect(shown.json.madeSecondsAgo).toBeLessThan(10);
      // how long ago, by the database's clock: a request made 7 minutes ago says so
      await q(`UPDATE sync_peer_requests SET created_at = created_at - interval '7 minutes', expires_at = expires_at - interval '7 minutes' WHERE id = $1`, [device.requestId]);
      const older = (await call(`/api/peer/pair/${device.requestId}`, owner())).json;
      expect(older.madeSecondsAgo).toBeGreaterThanOrEqual(420);
      expect(older.madeSecondsAgo).toBeLessThan(430);
      expect(older.expiresInSeconds).toBeLessThanOrEqual(180);
      expect((await call(`/api/peer/pair/${device.requestId}`, { cookie: w.member.ext })).status).toBe(403);
      expect((await call(`/api/peer/pair/${randomUUID()}`, owner())).status).toBe(404);
    });

    it("typed digits that are not the device's are refused: the attempt is counted on its request and nothing else changes; the ticket is not spent", async () => {
      const device = await askToPair();
      const other = await askToPair("another computer");
      const before = await pairingState();
      const wrong = await confirm(device, pairingCode(other.requestId, other.secretHash));
      expect([wrong.status, wrong.json.error]).toEqual([409, "peer_code_mismatch"]);
      const after = await pairingState();
      expect(withoutAttempts(after)).toEqual(withoutAttempts(before));
      expect([attemptsOf(after, device.requestId), attemptsOf(after, other.requestId)]).toEqual([1, 0]);
      // the ticket handed out for that try is still unspent (the digits are checked before it is spent)
      expect((await q(`SELECT count(*)::int AS n FROM fresh_proofs WHERE purpose = 'admit_node' AND used_at IS NULL AND actor_id = $1`, [w.owner.id])).rows[0]!.n).toBeGreaterThan(0);
      // still open: the right digits admit it
      expect((await confirm(device)).status).toBe(200);
    });

    it("the third wrong number voids the request: the right digits, the page and collect are then told it is voided, and nothing is admitted", async () => {
      const device = await askToPair();
      const right = pairingCode(device.requestId, device.secretHash);
      const wrongDigits = (n: number) => String((Number(right) + n) % 1_000_000).padStart(6, "0");
      expect((await confirm(device, wrongDigits(1))).json.error).toBe("peer_code_mismatch");
      expect((await confirm(device, wrongDigits(2))).json.error).toBe("peer_code_mismatch");
      const third = await confirm(device, wrongDigits(3));
      expect([third.status, third.json.error]).toEqual([409, "peer_request_voided"]);
      const before = await pairingState();
      expect(attemptsOf(before, device.requestId)).toBe(3);
      const voided = [409, "peer_request_voided"];
      const late = await confirm(device, right);
      expect([late.status, late.json.error]).toEqual(voided);
      const page = await call(`/api/peer/pair/${device.requestId}`, owner());
      expect([page.status, page.json.error]).toEqual(voided);
      const collected = await collect(device);
      expect([collected.status, collected.json.error]).toEqual(voided);
      // a voided request no longer counts as one waiting: three more can be asked for
      for (const name of ["a", "b", "c"]) await askToPair(name);
      await q(`DELETE FROM sync_peer_requests WHERE workspace_id = $1 AND id <> $2`, [ownWorkspace, device.requestId]);
      expect({ ...(await pairingState()), tickets: "" }).toEqual({ ...before, tickets: "" });
      expect((JSON.parse(before.peers) as Array<{ peer_node: string }>).some((p) => p.peer_node === device.node)).toBe(false);
    });

    it("wrong numbers sent at once are compared one after another: at most 3 are counted, the rest are told the request is voided, the right digits after them too", async () => {
      const device = await askToPair();
      const right = pairingCode(device.requestId, device.secretHash);
      const wrongDigits = (n: number) => String((Number(right) + n) % 1_000_000).padStart(6, "0");
      const tickets = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ticketWithoutEvidence(w.owner.ctx, "admit_node")));
      signedInAs = w.owner.ext; // for every request below at once (call() signs in one request at a time)
      let codes: string[];
      try {
        codes = await Promise.all(tickets.map(async (ticket, i) => {
          const res = await app.request(`/api/peer/pair/${device.requestId}/confirm`, {
            method: "POST", headers: { "content-type": "application/json", "x-onden-fresh-proof": ticket }, body: JSON.stringify({ code: wrongDigits(i + 1) }),
          });
          return ((await res.json()) as { error: string }).error;
        }));
      } finally { signedInAs = null; }
      expect(codes.sort()).toEqual(["peer_code_mismatch", "peer_code_mismatch", "peer_request_voided", "peer_request_voided", "peer_request_voided", "peer_request_voided"]);
      expect(attemptsOf(await pairingState(), device.requestId)).toBe(3);
      expect((await confirm(device, right)).json.error).toBe("peer_request_voided");
      expect((await q(`SELECT 1 FROM sync_peers WHERE peer_node = $1`, [device.node])).rows).toEqual([]);
    });

    it("a missing or wrong confirmation, or a person who is not the owner, cannot confirm; nothing changes", async () => {
      const device = await askToPair();
      const before = await pairingState();
      const noTicket = await call(`/api/peer/pair/${device.requestId}/confirm`, owner(), { method: "POST", body: { code: pairingCode(device.requestId, device.secretHash) } });
      expect([noTicket.status, noTicket.json.error]).toEqual([403, "fresh_proof_required"]);
      const otherPurpose = await call(`/api/peer/pair/${device.requestId}/confirm`, owner(), { method: "POST", body: { code: pairingCode(device.requestId, device.secretHash) }, headers: { "x-onden-fresh-proof": await ticketWithoutEvidence(w.owner.ctx, "snapshot_export") } });
      expect(otherPurpose.json.error).toBe("fresh_proof_invalid");
      const asMember = await call(`/api/peer/pair/${device.requestId}/confirm`, { cookie: w.member.ext }, { method: "POST", body: { code: pairingCode(device.requestId, device.secretHash) }, headers: { "x-onden-fresh-proof": await ticketWithoutEvidence(w.member.ctx, "admit_node") } });
      expect(asMember.status).toBe(403);
      const after = await pairingState();
      expect({ ...after, tickets: "" }).toEqual({ ...before, tickets: "" });
    });

    it("A6: while a snapshot table's stamps are not all made here, a device is not admitted (peer_assumption_tables, naming the label), and nothing changes", async () => {
      const device = await askToPair();
      const before = await pairingState();
      const refused = await withA6Broken(() => confirm(device));
      expect([refused.status, refused.json.error]).toEqual([409, "peer_assumption_tables"]);
      expect(refused.json.detail).toContain("node_edges");
      const after = await pairingState();
      expect({ ...after, tickets: "" }).toEqual({ ...before, tickets: "" });
      expect(after.peers).toBe(before.peers);
    });

    it("a node id this centre came to know after the request was made is refused at the confirmation (peer_node_known): nothing is admitted, the ticket is not spent", async () => {
      for (const vouchedBy of [randomUUID(), "self-restore"]) {
        const device = await askToPair();
        await q(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, $3)`, [ownWorkspace, device.node, vouchedBy]);
        try {
          const ticket = await ticketWithoutEvidence(w.owner.ctx, "admit_node");
          const before = await pairingState();
          const res = await call(`/api/peer/pair/${device.requestId}/confirm`, owner(), { method: "POST", body: { code: pairingCode(device.requestId, device.secretHash) }, headers: { "x-onden-fresh-proof": ticket } });
          expect([res.status, res.json.error], vouchedBy).toEqual([409, "peer_node_known"]);
          expect(await pairingState()).toEqual(before);
          const origin = (await q<{ vouched_by: string }>(`SELECT vouched_by FROM sync_origins WHERE workspace_id = $1 AND origin = $2`, [ownWorkspace, device.node])).rows;
          expect(origin).toEqual([{ vouched_by: vouchedBy }]); // not raised to a sender
        } finally {
          await q(`DELETE FROM sync_origins WHERE workspace_id = $1 AND origin = $2`, [ownWorkspace, device.node]);
        }
      }
    });

    it("the owner's confirmation admits the node as a sender, writes its row with a hash nobody holds, and closes the request", async () => {
      const device = await askToPair();
      const res = await confirm(device);
      expect(res.status, res.text).toBe(200);
      expect(res.json).toEqual({ name: "辦公室的筆電", kind: "desktop" });
      const origin = (await q<{ vouched_by: string }>(`SELECT vouched_by FROM sync_origins WHERE workspace_id = $1 AND origin = $2`, [ownWorkspace, device.node])).rows;
      expect(origin).toEqual([{ vouched_by: "admitted" }]);
      const peer = (await q<{ peer_role: string; credential_hash: string; credential: string | null; credential_used_at: Date | null; own_node_at_pairing: string; scope: string }>(
        `SELECT peer_role, credential_hash, credential, credential_used_at, own_node_at_pairing, scope FROM sync_peers WHERE workspace_id = $1 AND peer_node = $2`, [ownWorkspace, device.node])).rows;
      expect(peer).toEqual([{ peer_role: "device", credential_hash: expect.stringMatching(/^[0-9a-f]{64}$/), credential: null, credential_used_at: null, own_node_at_pairing: await localNodeId(), scope: "all" }]);
      expect((await call(`/api/peer/pair/${device.requestId}`, owner())).status).toBe(404); // confirmed: no longer open
      expect((await confirm(device)).status).toBe(404);
    });
  });

  describe("collecting", () => {
    ownerAlone("collecting-alone");

    it("a photographed QR code (the request id without S) collects nothing, before or after the confirmation; nothing changes", async () => {
      const device = await askToPair();
      let before = await pairingState();
      const guess = { requestId: device.requestId, secret: randomBytes(32).toString("base64url") };
      expect([(await collect(guess)).status, (await collect(guess)).json.error]).toEqual([404, "peer_request_unknown"]);
      expect(await pairingState()).toEqual(before);
      expect((await confirm(device)).status).toBe(200);
      before = await pairingState();
      const after = await collect(guess);
      expect([after.status, after.json.error, after.json.credential]).toEqual([404, "peer_request_unknown", undefined]);
      expect(await pairingState()).toEqual(before);
    });

    it("before the owner confirms the device is told to wait; then it collects a credential, whose hash alone is kept", async () => {
      const device = await askToPair();
      const before = await pairingState();
      expect((await collect(device)).json.error).toBe("peer_not_confirmed");
      expect(await pairingState()).toEqual(before);
      await confirm(device);
      const got = await collect(device);
      expect(got.status).toBe(200);
      expect(got.json.credential).toMatch(/^ondp_[A-Za-z0-9_-]{43}$/);
      expect(got.json.hubNode).toBe(await localNodeId());
      expect(got.json.workspaceId).toBe(ownWorkspace);
      const row = (await q<{ credential_hash: string }>(`SELECT credential_hash FROM sync_peers WHERE peer_node = $1`, [device.node])).rows[0]!;
      expect(row.credential_hash).toBe(sha256(got.json.credential));
      expect(JSON.stringify((await q(`SELECT * FROM sync_peers WHERE peer_node = $1`, [device.node])).rows)).not.toContain(got.json.credential);
    });

    it("a lost collect answer is collected again (the lost credential opens nothing); once the credential is used, collect is refused and nothing changes", async () => {
      const device = await askToPair();
      await confirm(device);
      const lost = (await collect(device)).json.credential as string;
      const again = (await collect(device)).json.credential as string;
      expect(again).not.toBe(lost);
      expect((await call("/api/peer/snapshot", { bearer: lost })).status).toBe(401);
      const read = await readSnapshot(again);
      expect(read.status).toBe(200);
      expect(read.lines.at(-1)?.kind).toBe("manifest");
      const before = await pairingState();
      const late = await collect(device);
      expect([late.status, late.json.error]).toEqual([409, "peer_credential_used"]);
      expect(await pairingState()).toEqual(before);
    });
  });

  it("a request runs out 10 minutes after it was made, by the database's clock: then the page, the confirmation and collect all say it expired (410)", async () => {
    const device = await askToPair();
    const ttl = (await q<{ s: number }>(`SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM sync_peer_requests WHERE id = $1`, [device.requestId])).rows[0]!.s;
    expect(ttl).toBe(600);
    await q(`UPDATE sync_peer_requests SET created_at = created_at - interval '10 minutes', expires_at = expires_at - interval '10 minutes' WHERE id = $1`, [device.requestId]);
    const before = await pairingState();
    const expired = [410, "peer_request_expired"];
    const page = await call(`/api/peer/pair/${device.requestId}`, owner());
    expect([page.status, page.json.error]).toEqual(expired);
    const confirmed = await confirm(device);
    expect([confirmed.status, confirmed.json.error]).toEqual(expired);
    const collected = await collect(device);
    expect([collected.status, collected.json.error]).toEqual(expired);
    // a wrong S is still unknown: only the device that asked learns how its request ended
    expect((await collect({ requestId: device.requestId, secret: randomBytes(32).toString("base64url") })).json.error).toBe("peer_request_unknown");
    const after = await pairingState();
    expect({ ...after, tickets: "" }).toEqual({ ...before, tickets: "" });
  });

  describe("removing (transport batch 10)", () => {
    it("the owner removes a device on the list; its credential opens nothing, and the same node is never paired again (asked again: refused, nothing written)", async () => {
      const device = await addedDevice("removed then asked again");
      const id = (await q<{ id: string }>(`SELECT id::text FROM sync_peers WHERE peer_node = $1`, [device.node])).rows[0]!.id;
      const removed = await call(`/api/peer/devices/${id}`, owner(), { method: "DELETE" });
      expect([removed.status, removed.json], removed.text).toEqual([200, { removed: true }]);
      // the removed device's own credential is told it was removed; any other unknown one learns only that it is not taken
      const told = await call("/api/peer/snapshot", { bearer: device.credential });
      expect([told.status, told.json.error]).toEqual([401, "peer_revoked"]);
      const other = await call("/api/peer/snapshot", { bearer: `ondp_${randomBytes(32).toString("base64url")}` });
      expect([other.status, other.json.error]).toEqual([401, "unauthorized"]);

      // the same node asks to be added again: refused at the request (this centre knows the node) or, if a request slipped in, at the owner's confirmation
      const before = await pairingState();
      const secret = randomBytes(32).toString("base64url");
      const asked = await call("/api/peer/pair/request", nobody, { method: "POST", body: { node: device.node, kind: "desktop", name: "again", secretHash: sha256(secret) } });
      if (asked.status === 200) {
        const again = { node: device.node, secret, secretHash: sha256(secret), requestId: asked.json.requestId as string };
        const confirmed = await confirm(again);
        expect([confirmed.status, confirmed.json.error]).toEqual([409, expect.stringMatching(/^peer_(already_paired|node_known)$/)]);
      } else {
        expect([asked.status, asked.json.error]).toEqual([409, "peer_node_known"]);
        expect(await pairingState()).toEqual(before);
      }
      expect((await q<{ vouched_by: string; revoked: boolean }>(
        `SELECT o.vouched_by, p.revoked_at IS NOT NULL AS revoked FROM sync_origins o JOIN sync_peers p ON p.peer_node = o.origin WHERE o.origin = $1`, [device.node])).rows)
        .toEqual([{ vouched_by: "revoked", revoked: true }]);
    });
  });

  describe("joining", () => {
    ownerAlone("joining-alone");

    const arrivals = [
      ["another person", () => newPerson(ownWorkspace, "Friend").then((p) => p.id)],
      ["an unclaimed invitation", async () => (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type, invite_email) VALUES ($1, 'Invited', 'human', $2) RETURNING id::text`, [ownWorkspace, `${randomUUID()}@example.test`])).rows[0]!.id],
    ] as const;
    /** Removed, and the owner put in what they leave behind, which would otherwise stop the snapshot under A1. */
    const leave = async (id: string) => {
      await removeActor(w.owner.ctx, id);
      await q(`INSERT INTO space_members (space_id, actor_id, permission) SELECT s.id, $2, 'edit' FROM spaces s
               WHERE s.workspace_id = $1 AND s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM space_members m WHERE m.space_id = s.id)`, [ownWorkspace, w.owner.id]);
    };

    it.each(arrivals)("A2: %s is refused with the exchange's code (peer_assumption_members); nothing is read or changed", async (_who, arrive) => {
      const device = await addedDevice();
      const id = await arrive();
      try {
        const before = await pairingState();
        const res = await readSnapshot(device.credential);
        expect([res.status, res.json?.error]).toEqual([409, "peer_assumption_members"]);
        expect(res.lines.some((l) => l.kind === "page" || l.kind === "hello")).toBe(false);
        expect(await pairingState()).toEqual(before);
      } finally {
        await leave(id);
      }
      expect((await readSnapshot(device.credential)).lines.at(-1)?.kind).toBe("manifest");
    });

    it("A2 inside the read: a person who arrives after the first check and before the first row is refused and no page leaves", async () => {
      const device = await addedDevice();
      let id = "";
      snapshotGap.afterSpend = async () => { id = await arrivals[0][1](); };
      try {
        const res = await readSnapshot(device.credential);
        expect(id, "the gap ran: the person came after the first check").not.toBe("");
        expect([res.status, res.json?.error]).toEqual([409, "peer_assumption_members"]);
        expect(res.lines.some((l) => l.kind === "page" || l.kind === "hello")).toBe(false);
      } finally {
        snapshotGap.afterSpend = null;
        if (id) await leave(id);
      }
    });

    it("a device reads the snapshot until it says it joined, at the cut it was handed and no other; after that the snapshot and joined are refused; refusals change nothing", async () => {
      const device = await addedDevice();
      const first = await readSnapshot(device.credential);
      const second = await readSnapshot(device.credential); // a join cut midway starts again
      expect(second.lines.at(-1)?.kind).toBe("manifest");
      expect(second.cut).toBe(first.cut);
      let before = await pairingState();
      for (const cut of [first.cut! + 1, -1]) {
        const res = await call("/api/peer/joined", { bearer: device.credential }, { method: "POST", body: { cut } });
        expect(res.status, `cut ${cut}`).toBeGreaterThanOrEqual(400);
      }
      expect(await pairingState()).toEqual(before);
      const joined = await call("/api/peer/joined", { bearer: device.credential }, { method: "POST", body: { cut: first.cut } });
      expect(joined.status, joined.text).toBe(200);
      const row = (await q<{ joined_cut: string; joined_from: string }>(`SELECT joined_cut::text, joined_from FROM sync_peers WHERE peer_node = $1`, [device.node])).rows[0]!;
      expect(row).toEqual({ joined_cut: String(first.cut), joined_from: await localNodeId() });
      before = await pairingState();
      expect((await readSnapshot(device.credential)).json?.error).toBe("peer_already_joined");
      // the same cut told again (the device did not hear the answer) is answered as done; another cut is refused
      expect((await call("/api/peer/joined", { bearer: device.credential }, { method: "POST", body: { cut: first.cut } })).json).toEqual({ joined: true });
      expect((await call("/api/peer/joined", { bearer: device.credential }, { method: "POST", body: { cut: first.cut! + 1 } })).json.error).toBe("peer_already_joined");
      expect(await pairingState()).toEqual(before);
    });

    it("A6 refuses the snapshot too, before anything is read or the credential counts as used", async () => {
      const device = await addedDevice();
      const before = await pairingState();
      const res = await withA6Broken(() => readSnapshot(device.credential));
      expect([res.status, res.json?.error]).toEqual([409, "peer_assumption_tables"]);
      expect(await pairingState()).toEqual(before);
    });

    it("A1: a space the owner does not read is refused with the exchange's code (peer_assumption_scope), naming the space; nothing is read or changed", async () => {
      const device = await addedDevice();
      const hidden = await makeSpace(ownWorkspace, "a room nobody is in", []);
      try {
        const before = await pairingState();
        const res = await readSnapshot(device.credential);
        expect([res.status, res.json?.error, res.json?.spaces]).toEqual([409, "peer_assumption_scope", [hidden]]);
        expect(res.lines.some((l) => l.kind === "page")).toBe(false);
        expect(await pairingState()).toEqual(before);
      } finally {
        await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [hidden]);
      }
      expect((await readSnapshot(device.credential)).lines.at(-1)?.kind).toBe("manifest");
    });

    it("A1 inside the read: a space the owner does not read, made after the first check and before the first row, is refused (peer_assumption_scope) and no page leaves", async () => {
      const device = await addedDevice();
      let hidden = "";
      snapshotGap.afterSpend = async () => { hidden = await makeSpace(ownWorkspace, "made between the two checks", []); };
      try {
        const res = await readSnapshot(device.credential);
        expect(hidden, "the gap ran: the space was made after the first check").not.toBe("");
        expect([res.status, res.json?.error, res.json?.spaces]).toEqual([409, "peer_assumption_scope", [hidden]]);
        expect(res.lines.some((l) => l.kind === "page" || l.kind === "hello")).toBe(false);
      } finally {
        snapshotGap.afterSpend = null;
        if (hidden) await q(`UPDATE spaces SET deleted_at = now() WHERE id = $1`, [hidden]);
      }
      expect((await readSnapshot(device.credential)).lines.at(-1)?.kind).toBe("manifest");
    });

    it("a device whose centre took a new node id since (a restore) is refused (peer_hub_restored)", async () => {
      const device = await addedDevice();
      await q(`UPDATE sync_peers SET own_node_at_pairing = $2 WHERE peer_node = $1`, [device.node, randomUUID()]);
      const before = await pairingState();
      expect((await readSnapshot(device.credential)).json?.error).toBe("peer_hub_restored");
      expect(await pairingState()).toEqual(before);
    });
  });

  describe("migration 233 deletes the empty owner-only space 「受限」 nobody ever used (so A1 does not hold up the join of a database migrated from nothing)", () => {
    it("a database migrated from nothing has no such space left", async () => {
      const left = await q(`SELECT 1 FROM spaces s JOIN workspaces w ON w.id = s.workspace_id WHERE w.slug = 'default' AND s.name = '受限' AND s.deleted_at IS NULL`);
      expect(left.rows).toEqual([]);
    });

    it("only an unused one goes: a member, a note, a write after the migrations, its id in a person's preferences or an earlier delete keeps it; the one that goes leaves its tombstone", async () => {
      const ws = await newWorkspace("restricted"); // no person: no owner, as at migration 094
      const helper = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1, 'An AI', 'agent') RETURNING id::text`, [ws])).rows[0]!.id;
      const make = async (deleted = false) => (await q<{ id: string }>(
        `INSERT INTO spaces (workspace_id, name, kind, capabilities, deleted_at) VALUES ($1, '受限', 'shared', '{"publish": false, "external_ai": false, "backup": true, "shared_seen": false}'::jsonb, ${deleted ? "now()" : "NULL"}) RETURNING id::text`, [ws])).rows[0]!.id;
      const unused = await make(), withMember = await make(), withNote = await make(), writtenSince = await make(), namedInPrefs = await make(), deletedBefore = await make(true);
      const all = [unused, withMember, withNote, writtenSince, namedInPrefs, deletedBefore];
      // as 094 made them: before any stamp existed, so the genesis pass (the one that stamped every older row) gives them their stamps
      for (const id of all) {
        await q(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND (table_name = 'spaces' OR table_name LIKE 'spaces.%') AND row_key LIKE $2`, [ws, `${id}%`]);
        await q(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1 AND (table_name = 'spaces' OR table_name LIKE 'spaces.%') AND row_key LIKE $2`, [ws, `${id}%`]);
      }
      await q(`SELECT * FROM sync_genesis_pass()`);
      expect((await q(`SELECT 1 FROM sync_stamps WHERE row_key = $1 AND origin <> 'genesis'`, [unused])).rows).toEqual([]);
      await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'view')`, [withMember, helper]);
      await newNote(ws, "kept", withNote);
      await q(`UPDATE spaces SET capabilities = capabilities || '{"publish": true}'::jsonb WHERE id = $1`, [writtenSince]);
      await seedQ(`INSERT INTO actor_prefs (actor_id, key, value) VALUES ($1, 'nav', $2::jsonb)`, [helper, JSON.stringify({ pinnedSpaces: [namedInPrefs] })]);

      await rerunMigration("233_sync_peers");
      const live = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE id = ANY($1::uuid[])`, [all])).rows.map((r) => r.id).sort();
      expect(live).toEqual([withMember, withNote, writtenSince, namedInPrefs, deletedBefore].sort());
      const tombstone = (await q<{ deleted: boolean; origin: string }>(`SELECT deleted, origin FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'spaces' AND row_key = $2 AND field = '*'`, [ws, unused])).rows;
      expect(tombstone).toEqual([{ deleted: true, origin: await localNodeId() }]);
      // run again: nothing more goes
      await rerunMigration("233_sync_peers");
      expect((await q(`SELECT id FROM spaces WHERE id = ANY($1::uuid[])`, [all])).rows).toHaveLength(5);
    });

    it("a device's name is held to DEVICE_NAME_MAX by the server, the inputs and both tables' CHECK", async () => {
      for (const table of ["sync_peers", "sync_peer_requests"]) {
        const checks = (await q<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`, [table])).rows.map((r) => r.def);
        const limit = checks.map((d) => /length\(name\) <= (\d+)/.exec(d)?.[1]).find(Boolean);
        expect(Number(limit), table).toBe(DEVICE_NAME_MAX);
      }
    });

    it("the columns the migration looks at are every column that can name a space when it runs", async () => {
      const all = (await q<{ c: string }>(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
        WHERE table_schema = current_schema() AND (column_name = 'space_id' OR column_name LIKE '%\\_space\\_id' ESCAPE '\\') ORDER BY 1`)).rows.map((r) => r.c);
      const migrations = await listMigrations();
      const at = migrations.findIndex((m) => m.version === "233_sync_peers");
      const sql = migrations[at]!.sql;
      // A table a later migration makes is not there yet when 233 runs, so it can hold no space 233 would delete.
      const madeLater = new Set(migrations.slice(at + 1).flatMap((m) => [...m.sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gm)].map((x) => x[1]!)));
      const columns = all.filter((c) => !madeLater.has(c.split(".")[0]!));
      const looked = [...sql.slice(sql.lastIndexOf("DELETE FROM spaces s")).matchAll(/FROM (\w+) x WHERE x\.(\w+) = s\.id(?:::text)?(?: OR x\.(\w+) = s\.id)?/g)]
        .flatMap((m) => [`${m[1]}.${m[2]}`, ...(m[3] ? [`${m[1]}.${m[3]}`] : [])]).sort();
      // 233 still names ds_ops (the old distributed-sync trial's table, dropped by 258); no such column is in the schema now, and the migration makes its own stand-in
      expect(looked.filter((c) => c !== "ds_ops.space_id")).toEqual(columns);
      expect(looked).toContain("ds_ops.space_id");
    });

    it("the file runs again where ds_ops is gone, with a stand-in that lasts one transaction, and a database that has the table never gets one", async () => {
      expect((await q(`SELECT to_regclass('ds_ops') AS t`)).rows[0]).toEqual({ t: null }); // 258 dropped it
      await rerunMigration("233_sync_peers");
      expect((await q(`SELECT to_regclass('ds_ops') AS t`)).rows[0]).toEqual({ t: null }); // the stand-in went with the transaction
      const guard = (await listMigrations()).find((m) => m.version === "233_sync_peers")!.sql.match(/DO \$\$\nBEGIN\n  IF to_regclass\('ds_ops'\) IS NULL THEN[\s\S]*?END \$\$;/)![0];
      await withTransaction(async () => {
        await q(`CREATE TABLE ds_ops (space_id text)`);
        await q(guard); // the table exists: the file makes nothing
        expect((await q(`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'ds_ops' AND relpersistence = 't'`)).rows[0]).toEqual({ n: 0 });
        await q(`DROP TABLE ds_ops`);
        await q(guard); // it does not: a temporary one
        expect((await q(`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'ds_ops' AND relpersistence = 't'`)).rows[0]).toEqual({ n: 1 });
        throw new Rollback();
      }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
    });
  });

  describe("attachments over /api/peer/media (the byte rail after an exchange)", () => {
    const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const nameOf = (ext = "png") => `${randomBytes(16).toString("hex")}.${ext}`;
    const PNG = (text: string) => Buffer.from(`\x89PNG fake ${text}`);
    const put = (credential: string, name: string, bytes: Uint8Array, headers: Record<string, string> = {}) =>
      app.request(`/api/peer/media/${name}`, { method: "PUT", headers: { authorization: `Bearer ${credential}`, "content-type": "application/octet-stream", "x-onden-media-size": String(bytes.byteLength), "x-onden-media-sha256": sha(bytes), ...headers }, body: new Uint8Array(bytes) });
    const get = (credential: string, name: string) => app.request(`/api/peer/media/${name}`, { headers: { authorization: `Bearer ${credential}` } });
    const manifest = (credential: string, names: string[]) => call("/api/peer/media/manifest", { bearer: credential }, { method: "POST", body: { names } });
    let dir = "";
    let mine = "", other = "";           // names a note of this workspace / of another workspace refers to
    let device: Device & { credential: string };
    let noteId = "";
    // The attachments travel under the notes' conditions (routes/peer.ts assertMediaMayTravel), so these run in a workspace whose owner is alone, with a device that has joined;
    // the world every other test here shares has a member in it. `w` and the workspace the app reads are put back after.
    let shared: { w: World; ws: string };
    const joined = async (name: string) => {
      const added = await addedDevice(name);
      const told = await call("/api/peer/joined", { bearer: added.credential }, { method: "POST", body: { cut: (await readSnapshot(added.credential)).cut } });
      expect(told.status, told.text).toBe(200);
      return added;
    };
    /** A person removed from the workspace: their personal space is left with nobody in it, which stops the manifest under A1 (the notes' rule, below) until the owner joins it. */
    const orphans = async () => (await q<{ id: string }>(`SELECT s.id::text FROM spaces s WHERE s.workspace_id = $1 AND s.kind = 'shared' AND s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM space_members m WHERE m.space_id = s.id)`, [ownWorkspace])).rows;
    const leave = async (id: string) => {
      await removeActor(w.owner.ctx, id);
      for (const space of await orphans()) await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [space.id, w.owner.id]);
    };
    beforeAll(async () => {
      shared = { w, ws: ownWorkspace };
      const ws = await newWorkspace("media-alone");
      const alone = await newPerson(ws, "Owner");
      await setWorkspaceOwner(ws, alone.id);
      w = { ws, owner: alone, member: null as unknown as World["member"], spaceA: await makeSpace(ws, "space A", [{ id: alone.id, permission: "edit" }]), spaceB: "" };
      ownWorkspace = ws;
      dir = mkdtempSync(join(tmpdir(), "onden-peer-media-"));
      useMediaFiles(diskMediaFiles(dir));
      device = await joined("media");
    });
    afterAll(() => { w = shared.w; ownWorkspace = shared.ws; useMediaFiles(diskMediaFiles()); rmSync(dir, { recursive: true, force: true }); });
    beforeEach(async () => {
      await mediaFiles().clear();
      mine = nameOf(); other = nameOf();
      noteId = await newNote(ownWorkspace, `holds ${mine}`, w.spaceA, `![](/api/media/${mine})`);
      const otherWs = await newWorkspace("elsewhere");
      await newNote(otherWs, "elsewhere", await makeSpace(otherWs, "elsewhere", []), `![](/api/media/${other})`);
    });

    it("refuses a request that is not a device: no sign-in 401; the owner, a member and an AI 403 or 401; nothing is stored or served", async () => {
      await mediaFiles().write(mine, PNG("held"));
      const bytes = PNG("sent");
      const agent = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1, 'An AI', 'agent') RETURNING id::text`, [ownWorkspace])).rows[0]!.id;
      const token = (await createToken(agent, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).plaintext;
      const member = await newPerson(ownWorkspace, "Member"); // a person of this workspace, signed in; gone again below
      for (const [who, cred] of [["nobody", nobody], ["the owner", owner()], ["a member", { cookie: member.ext }], ["an AI token", { bearer: token }]] as const) {
        const asked = [
          await call(`/api/peer/media/${mine}`, cred),
          await call(`/api/peer/media/${nameOf()}`, cred, { method: "PUT", headers: { "content-type": "application/octet-stream" } }),
          await call("/api/peer/media/manifest", cred, { method: "POST", body: { names: [mine] } }),
        ].map((r) => r.status);
        for (const status of asked) expect([401, 403], `${who}: ${asked}`).toContain(status);
      }
      expect(await mediaFiles().names()).toEqual([mine]);
      expect((await mediaFiles().read(mine))!.equals(PNG("held"))).toBe(true);
      expect(bytes.byteLength).toBeGreaterThan(0);
      await leave(member.id);
    });

    it("answers GET only for a file this workspace refers to and holds: another workspace's name, an unreferenced name and a name nobody stored are 404", async () => {
      const stray = nameOf();
      await mediaFiles().write(mine, PNG("mine")); await mediaFiles().write(other, PNG("other")); await mediaFiles().write(stray, PNG("stray"));
      const ok = await get(device.credential, mine);
      expect(ok.status).toBe(200);
      expect(Buffer.from(await ok.arrayBuffer()).equals(PNG("mine"))).toBe(true);
      expect((await get(device.credential, other)).status).toBe(404);   // another workspace's file
      expect((await get(device.credential, stray)).status).toBe(404);   // stored, nobody refers to it
      const missing = nameOf();
      await newNote(ownWorkspace, "refers, bytes never arrived", w.spaceA, `![](/api/media/${missing})`);
      expect((await get(device.credential, missing)).status).toBe(404);
    });

    it("refuses a name that is not a media id (a path, a temporary file): 400, nothing read", async () => {
      for (const bad of ["..%2F..%2Fetc%2Fpasswd", ".store-abc.tmp", "a%2Fb.png"]) {
        expect((await get(device.credential, bad)).status, bad).toBe(400);
        expect((await put(device.credential, bad, PNG("x"))).status, bad).toBe(400);
      }
    });

    it("PUT stores a referenced file once; the same bytes again change nothing", async () => {
      const bytes = PNG("first");
      const first = await put(device.credential, mine, bytes);
      expect([first.status, await first.json()]).toEqual([200, { stored: true }]);
      expect((await mediaFiles().read(mine))!.equals(bytes)).toBe(true);
      const again = await put(device.credential, mine, bytes);
      expect([again.status, await again.json()]).toEqual([200, { stored: false }]);
    });

    it("PUT never replaces a stored file: other bytes under the same name are 409 and the stored bytes stay", async () => {
      await mediaFiles().write(mine, PNG("the centre's own"));
      const res = await put(device.credential, mine, PNG("the device's"));
      expect([res.status, (await res.json() as { error: string }).error]).toEqual([409, "media_differs"]);
      expect((await mediaFiles().read(mine))!.equals(PNG("the centre's own"))).toBe(true);
    });

    it("PUT refuses what it cannot vouch for: a name this workspace does not refer to 404, a wrong size or hash 422, a type off the list 422; nothing is stored", async () => {
      const bytes = PNG("x");
      expect((await put(device.credential, other, bytes)).status).toBe(404);
      expect((await put(device.credential, nameOf(), bytes)).status).toBe(404);
      expect((await put(device.credential, mine, bytes, { "x-onden-media-sha256": sha(PNG("y")) })).status).toBe(422);
      expect((await put(device.credential, mine, bytes, { "x-onden-media-size": String(bytes.byteLength + 1) })).status).toBe(422);
      expect((await put(device.credential, mine, bytes, { "x-onden-media-sha256": "" })).status).toBe(422);
      const exe = nameOf("exe");
      await newNote(ownWorkspace, "refers to an exe", w.spaceA, `[x](/api/media/${exe})`);
      const refusedType = await put(device.credential, exe, bytes);
      expect([refusedType.status, (await refusedType.json() as { error: string }).error]).toEqual([422, "unsupported_type"]);
      expect(await mediaFiles().names()).toEqual([]);
    });

    it("refuses everything while another person (or an unclaimed invitation) is in the workspace, with the notes' code, and stores and returns nothing; it works again once they leave", async () => {
      await mediaFiles().write(mine, PNG("held"));
      const lacking = nameOf();
      await newNote(ownWorkspace, "refers, bytes not here", w.spaceA, `![](/api/media/${lacking})`);
      const asks = async () => {
        const out = [await manifest(device.credential, [mine]), await get(device.credential, mine), await put(device.credential, lacking, PNG("sent"))];
        return Promise.all(out.map(async (r) => r instanceof Response ? { status: r.status, error: ((await r.clone().json().catch(() => ({}))) as { error?: string }).error } : { status: r.status, error: (r.json as { error?: string })?.error }));
      };
      const arrivals = [
        ["a person", async () => (await newPerson(ownWorkspace, "Friend")).id],
        ["an unclaimed invitation", async () => (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type, invite_email) VALUES ($1, 'Invited', 'human', 'invited@example.test') RETURNING id::text`, [ownWorkspace])).rows[0]!.id],
      ] as const;
      for (const [who, arrive] of arrivals) {
        const id = await arrive();
        for (const r of await asks()) expect(r, who).toEqual({ status: 409, error: "peer_assumption_members" });
        expect(await mediaFiles().names(), who).toEqual([mine]);
        await removeActor(w.owner.ctx, id);
        // as for the notes (peerExchange.integration.test.ts A2): what the person leaves behind (a personal space nobody is in) stops the manifest under A1 until the owner
        // joins it; a file asked for on its own asks only the record and A2
        const orphaned = await orphans();
        const [list, got, stored] = await asks();
        expect([got, stored], `${who} gone`).toEqual([{ status: 200, error: undefined }, { status: 200, error: undefined }]);
        expect(list, `${who} gone`).toEqual(orphaned.length ? { status: 409, error: "peer_assumption_scope" } : { status: 200, error: undefined });
        for (const space of orphaned) await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [space.id, w.owner.id]);
        expect((await asks()).map((r) => r.status), `${who} gone, the owner in its space`).toEqual([200, 200, 200]);
        expect(await mediaFiles().names(), `${who} gone`).toEqual([mine, lacking].sort());
        await mediaFiles().remove(lacking);
      }
    });

    it("refuses a device that has not joined, and a device the owner removed; nothing is stored or returned", async () => {
      await mediaFiles().write(mine, PNG("held"));
      const unjoined = await addedDevice("not joined");
      const gone = await joined("removed after joining");
      await q(`UPDATE sync_peers SET revoked_at = now() WHERE peer_node = $1`, [gone.node]);
      const lacking = nameOf();
      await newNote(ownWorkspace, "refers, bytes not here", w.spaceA, `![](/api/media/${lacking})`);
      for (const [who, d, codes] of [["not joined", unjoined, ["peer_assumption_not_joined"]], ["removed", gone, ["peer_revoked", "unauthorized"]]] as const) {
        const answers = [await manifest(d.credential, [mine]), await get(d.credential, mine), await put(d.credential, lacking, PNG("sent"))];
        for (const a of answers) {
          expect([401, 403, 409], who).toContain(a.status);
          const body = (a instanceof Response ? await a.clone().json().catch(() => null) : a.json) as { error?: string } | null;
          if (a.status !== 401) expect(codes, `${who}: ${body?.error}`).toContain(body?.error);
        }
      }
      expect(await mediaFiles().names()).toEqual([mine]);
    });

    it("PUT answers a file over its type's cap with 413 file_too_large and stores nothing (an svg is held to 2 MB)", async () => {
      const svg = nameOf("svg");
      await newNote(ownWorkspace, "refers to an svg", w.spaceA, `![](/api/media/${svg})`);
      const big = Buffer.alloc(2 * 1024 * 1024 + 1, "a");
      const res = await put(device.credential, svg, big);
      expect([res.status, (await res.json() as { error: string }).error]).toEqual([413, "file_too_large"]);
      expect(await mediaFiles().names()).toEqual([]);
    });

    it("PUT answers a body past the limit with 413, not 500", async () => {
      const res = await app.request(`/api/peer/media/${mine}`, { method: "PUT", headers: { authorization: `Bearer ${device.credential}`, "content-length": String(MAX_MEDIA_REQUEST_BYTES + 1), "x-onden-media-size": "1", "x-onden-media-sha256": sha(PNG("x")) }, body: PNG("x") });
      expect(res.status).toBe(413);
    });

    it("the manifest lists what this workspace refers to and holds with size and hash, names it refers to and lacks as missing, and nothing else", async () => {
      await mediaFiles().write(mine, PNG("mine")); await mediaFiles().write(other, PNG("other"));
      const lacking = nameOf();
      await newNote(ownWorkspace, "refers, bytes not here", w.spaceA, `![](/api/media/${lacking})`);
      const res = await manifest(device.credential, [mine, other, lacking, nameOf(), "../x"]);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ files: [{ name: mine, size: PNG("mine").byteLength, sha256: sha(PNG("mine")) }], missing: [lacking] });
      expect((await manifest(device.credential, Array.from({ length: 4_001 }, nameOf))).status).toBe(400);
    });

    it("reads no note for names while the workspace is unchanged, and sees a new reference at once", async () => {
      await mediaFiles().write(mine, PNG("mine"));
      expect((await get(device.credential, mine)).status).toBe(200);
      const before = scanned.calls;
      for (let i = 0; i < 5; i++) {
        expect((await get(device.credential, mine)).status).toBe(200);
        expect((await manifest(device.credential, [mine])).status).toBe(200);
      }
      expect(scanned.calls).toBe(before);
      const added = nameOf();
      await mediaFiles().write(added, PNG("added"));
      expect((await get(device.credential, added)).status).toBe(404);
      const saved = await call(`/api/nodes/${noteId}`, owner(), { method: "PATCH", body: { markdown: `![](/api/media/${mine}) ![](/api/media/${added})` } });
      expect(saved.status, saved.text).toBe(200);
      expect((await get(device.credential, added)).status).toBe(200);
      expect(scanned.calls).toBeGreaterThan(before);
    });
  });

  it("a person who is not the owner adds nothing, even with a fresh confirmation", async () => {
    const stranger = await newPerson(ownWorkspace, "Stranger");
    const device = await askToPair();
    const before = await pairingState();
    const res = await call(`/api/peer/pair/${device.requestId}/confirm`, { cookie: stranger.ext }, { method: "POST", body: { code: pairingCode(device.requestId, device.secretHash) }, headers: { "x-onden-fresh-proof": await ticketWithoutEvidence(stranger.ctx, "admit_node") } });
    expect(res.status).toBe(403);
    const after = await pairingState();
    expect({ ...after, tickets: "" }).toEqual({ ...before, tickets: "" });
  });
});
