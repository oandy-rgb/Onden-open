// Settings › My devices (services/myDevices.ts; GET /api/me/devices): the server first, then the asking person's own connected devices, then the joined
// computers. Who may see it (a person, their own only), several tabs as one row, a closed connection leaving, a joined computer listed once.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { DEVICE_ID_HEADER } from "@onden/markdown";
import type { MyDevices } from "@onden/markdown/contract";

// what this process is: a server (null) or one of the owner's devices that joined one
const copy = vi.hoisted(() => ({ kind: null as "browser" | null, hubUrl: null as string | null, hubDevices: vi.fn() }));
vi.mock("../services/peerJoin.js", async (original) => ({
  ...(await original<typeof import("../services/peerJoin.js")>()),
  deviceKind: () => copy.kind, joinedHubUrl: async () => copy.hubUrl, hubDevices: copy.hubDevices,
}));

const { apiOnError } = await import("../httpError.js");
const { withRequestDevice } = await import("../requestContext.js");
const { getWorkspaceId, q } = await import("../db.js");
const { default: meRouter } = await import("../routes/me.js");
const { default: eventsRouter } = await import("../routes/events.js");
const { listMyDevicesForDevice, resolvePeerCredential } = await import("../services/peerAdmission.js");
const { localNodeId } = await import("../spine/stamps.js");
const { persistActor } = await import("./helpers/persistActor.js");
const { setWorkspaceOwner } = await import("./helpers/setOwner.js");
type ActorCtx = import("../types.js").ActorCtx;

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

let actor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
// as app.ts does: the device a request names rides it
app.use("*", async (c, next) => {
  c.set("actor", actor);
  const device = c.req.header(DEVICE_ID_HEADER);
  return device ? withRequestDevice(device, next) : next();
});
app.route("/api/me", meRouter);
app.route("/api/events", eventsRouter);

const ANDROID = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
const LAPTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0";

describe.skipIf(!isTestDb)("which devices a person has (GET /api/me/devices)", () => {
  let ws: string;
  let owner: ActorCtx;
  let member: ActorCtx;
  let ownerBefore: string | null;
  let joinedId: string;
  let credential: string;
  const switchWas = process.env.ONDEN_PEER_TRANSPORT;
  const phone = randomUUID();
  const laptop = randomUUID();
  const open: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    process.env.ONDEN_PEER_TRANSPORT = "1";
    ws = await getWorkspaceId();
    ownerBefore = (await q<{ owner_actor_id: string | null }>(`SELECT owner_actor_id FROM workspaces WHERE id = $1`, [ws])).rows[0]!.owner_actor_id;
    owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    member = await persistActor(ws, { id: "", name: "Member", role: "editor", type: "human" });
    await setWorkspaceOwner(ws, owner.id);
    credential = `ondp_${randomBytes(32).toString("base64url")}`;
    joinedId = (await q<{ id: string }>(
      `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, credential_hash, credential_used_at, joined_cut, joined_from)
       VALUES ($1, 'device', $2, $3, '辦公室的筆電', 'desktop', $4, now(), 1, $3) RETURNING id`,
      [ws, randomUUID(), await localNodeId(), createHash("sha256").update(credential).digest("hex")])).rows[0]!.id;
  }, 60_000);
  beforeEach(async () => {
    await Promise.all(open.splice(0).map((close) => close()));
    actor = owner;
    copy.kind = null;
    copy.hubUrl = null;
    copy.hubDevices.mockReset();
  });
  afterAll(async () => {
    await Promise.all(open.splice(0).map((close) => close()));
    if (switchWas === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = switchWas;
    await q(`DELETE FROM sync_peers WHERE id = $1`, [joinedId]);
    await setWorkspaceOwner(ws, ownerBefore);
  });

  /** One tab's event stream, held open until the returned close (or the next test). */
  async function connect(who: ActorCtx, device: string, userAgent: string): Promise<() => Promise<void>> {
    actor = who;
    const res = await app.request(`/api/events/stream?device=${device}`, { headers: { "user-agent": userAgent } });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // ": connected": the stream is set up
    const close = async () => { await reader.cancel().catch(() => undefined); };
    open.push(close);
    return close;
  }
  async function ask(who: ActorCtx, device: string = phone, userAgent = ANDROID): Promise<Response> {
    actor = who;
    return app.request("/api/me/devices", { headers: { "user-agent": userAgent, [DEVICE_ID_HEADER]: device } });
  }
  const rows = async (who: ActorCtx, device?: string, userAgent?: string) => ((await (await ask(who, device, userAgent)).json()) as MyDevices).rows;
  const short = async (who: ActorCtx) => (await rows(who)).map((r) => [r.role, r.name, r.thisDevice]);

  it("lists the server first, then this device (marked), the other connected ones, and the joined computer once", async () => {
    await connect(owner, laptop, LAPTOP);
    expect(await short(owner)).toEqual([
      ["server", null, false], ["connected", "Chrome · Android", true], ["connected", "Edge · Windows", false], ["joined", "辦公室的筆電", false],
    ]);
    expect(JSON.stringify(await rows(owner))).not.toContain(laptop); // no device id reaches the page
  });

  it("counts several tabs of one device as one row, and drops a device only when its last connection ended", async () => {
    await connect(owner, phone, ANDROID); // this device's own stream adds no second row
    const first = await connect(owner, laptop, LAPTOP);
    const second = await connect(owner, laptop, LAPTOP);
    const connected = async () => (await rows(owner)).filter((r) => r.role === "connected").map((r) => r.name);
    expect(await connected()).toEqual(["Chrome · Android", "Edge · Windows"]);
    await first();
    expect(await connected()).toEqual(["Chrome · Android", "Edge · Windows"]);
    await second();
    await vi.waitFor(async () => expect(await connected()).toEqual(["Chrome · Android"]));
  });

  it("shows a person only their own connections, and the joined computers only to the owner", async () => {
    await connect(owner, laptop, LAPTOP);
    expect(await short(member)).toEqual([["server", null, false], ["connected", "Chrome · Android", true]]);
    const mine = await (await ask(member)).json() as MyDevices;
    expect(mine.addable).toBe(false);
    // and may not start a copy of their own; nor may the owner while someone else is here
    expect(mine.ownCopy).toBe("owner_only");
    expect((await (await ask(owner)).json() as MyDevices).ownCopy).toBe("members");
  });

  it("refuses an AI token and a temporary session, and counts neither's connection", async () => {
    const token: ActorCtx = { ...owner, tokenScope: { tokenId: randomUUID() } as never };
    const session: ActorCtx = { ...owner, type: "session", sessionScope: { sessionId: randomUUID() } as never };
    for (const who of [token, session]) expect((await ask(who)).status).toBe(403);
    await connect(token, laptop, LAPTOP);
    await connect(session, randomUUID(), LAPTOP);
    expect((await rows(owner)).filter((r) => r.role === "connected")).toHaveLength(1);
  });

  it("never echoes a user agent: an unknown one is a row without a name", async () => {
    const answer = await (await ask(owner, phone, "<script>alert(1)</script> 10.0.0.7")).text();
    expect(answer).not.toMatch(/script|10\.0\.0\.7/);
    expect((JSON.parse(answer) as MyDevices).rows[1]).toMatchObject({ name: null, icon: "browser", thisDevice: true });
  });

  it("tells a device that asks which row is its own", async () => {
    const list = await listMyDevicesForDevice((await resolvePeerCredential(credential))!);
    expect(list.filter((d) => d.self).map((d) => d.id)).toEqual([joinedId]);
  });

  it("on a device's own copy marks the server it joined and this device, each once; before it joined there is nothing to list", async () => {
    copy.kind = "browser";
    expect((await (await ask(owner)).json() as MyDevices).rows).toEqual([]);
    copy.hubUrl = "https://onden.example.ts.net";
    copy.hubDevices.mockResolvedValue([{ id: joinedId, name: "手機的瀏覽器", kind: "browser", standing: "synced", lastSyncAt: null, refusal: null, stuckOn: null, self: true }]);
    expect(await short(owner)).toEqual([["server", "https://onden.example.ts.net", false], ["joined", "手機的瀏覽器", true]]);
  });

  it("keeps the server and this device when the server's list cannot be had", async () => {
    copy.kind = "browser";
    copy.hubUrl = "https://onden.example.ts.net";
    const { CodedStatusError } = await import("../statusError.js");
    copy.hubDevices.mockRejectedValue(new CodedStatusError(409, "peer_unreachable", "no answer"));
    const list = await (await ask(owner)).json() as MyDevices;
    expect(list.rows.map((r) => [r.role, r.thisDevice])).toEqual([["server", false], ["connected", true]]);
    expect(list.problem).toBe("peer_unreachable");
  });
});
