import { Hono, type Context } from "hono";
import { z } from "zod";
import { requirePeer } from "../../services/peerAdmission.js";
import { assertCurrentTurn, assertDeviceMayCoedit, takeJoinTurn } from "../../services/peerCollabGate.js";
import { ownerOf } from "../../services/receivedDerivation.js";
import { resolveCurrentActor } from "../../spine/currentActor.js";
import { parseBody, parseQuery, uuidParam } from "../../routes/params.js";
import type { ActorCtx, PeerCtx } from "../../types.js";
import { collabRooms, type Caller } from "./rooms.js";
import { cursorBody, handBackBody, leaveBody, streamQuery, typingBody } from "./routes.js";
import { serveStream } from "./stream.js";

// /api/peer/collab: the rooms of routes.ts for one of the owner's devices, asked with its credential (ONDEN_PEER_COLLAB=1). The device's backend is the
// caller, not its page. A device types as the workspace owner; only these routes accept its credential (app.ts refuses it outside /api/peer). Every request
// passes services/peerCollabGate.ts before a room is looked at, and an editor belongs to the device that joined it.
// Turn code: `join` takes { turn, next } and rotates it; every other request brings the current one in X-Onden-Peer-Turn (absent before the first).
const router = new Hono<{ Variables: { actor: ActorCtx | null; peer?: PeerCtx | null } }>();
type Ctx = Context<{ Variables: { actor: ActorCtx | null; peer?: PeerCtx | null } }>;

/** The device that asks, checked, and who the room is told of: the owner it types for, read now, as that device. */
async function deviceCall(c: Ctx, opts: { full: boolean; turn: "current" | "joining" }) {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  const noteId = uuidParam(c, "nodeId");
  await assertDeviceMayCoedit(peer, { full: opts.full });
  if (opts.turn === "current") await assertCurrentTurn(peer, c.req.header("X-Onden-Peer-Turn") ?? null);
  const owner = await resolveCurrentActor({ id: (await ownerOf(peer.workspaceId)).id, tokenScope: undefined }, peer.workspaceId);
  const who: Caller = { ...owner, peerNode: peer.peerNode };
  return { peer, noteId, who, workspaceId: peer.workspaceId };
}

// Whether the rooms are open to this device: the device's screens offer live editing only when its server does (this route is there only when it does).
router.get("/open", async (c) => {
  await assertDeviceMayCoedit(requirePeer(c.get("peer"), c.get("actor")), { full: false });
  return c.json({ open: true });
});

// `engines`: what the device's page follows besides engine A, passed on as it said it (routes.ts)
const joinBody = z.object({ turn: z.string().max(64).nullable(), next: z.string().max(64), engines: z.array(z.string().max(32)).max(8).optional() }).strict();
router.post("/notes/:nodeId/join", async (c) => {
  const d = await deviceCall(c, { full: true, turn: "joining" });
  const body = await parseBody(c, joinBody);
  return c.json(await collabRooms.join(d.who, d.workspaceId, d.noteId, () => {}, { follows: body.engines, admit: () => takeJoinTurn(d.peer, body.turn, body.next) }));
});

router.get("/notes/:nodeId/stream", async (c) => {
  const d = await deviceCall(c, { full: true, turn: "current" });
  const query = parseQuery(c, streamQuery);
  const held = await collabRooms.admitStream(d.who, d.workspaceId, d.noteId, query.client_id);
  const lastSeen = c.req.header("Last-Event-ID");
  const since = lastSeen ? z.coerce.number().int().min(0).parse(lastSeen) : query.since ?? null;
  return serveStream(c, held, d.workspaceId, d.noteId, query.client_id, since);
});

router.post("/notes/:nodeId/updates", async (c) => {
  const d = await deviceCall(c, { full: false, turn: "current" });
  const body = await parseBody(c, typingBody);
  const key = c.req.header("Idempotency-Key") ?? undefined;
  return c.json(await collabRooms.submit(d.who, d.workspaceId, d.noteId, body.client_id, body.version, body.updates, key));
});

router.post("/notes/:nodeId/handback", async (c) => {
  const d = await deviceCall(c, { full: false, turn: "current" });
  const body = await parseBody(c, handBackBody);
  return c.json(await collabRooms.handBack(d.who, d.workspaceId, d.noteId, body.client_id, body.version, body.updates));
});

// What the device asks before it writes the note itself (the room has no such step for a browser): the editor is out, and the answer is the stored text.
router.post("/notes/:nodeId/seal", async (c) => {
  const d = await deviceCall(c, { full: false, turn: "current" });
  const body = await parseBody(c, leaveBody);
  return c.json(await collabRooms.seal(d.who, d.workspaceId, d.noteId, body.client_id));
});

router.post("/notes/:nodeId/cursor", async (c) => {
  const d = await deviceCall(c, { full: false, turn: "current" });
  const body = await parseBody(c, cursorBody);
  return c.json(await collabRooms.cursor(d.who, d.workspaceId, d.noteId, body));
});

router.post("/notes/:nodeId/leave", async (c) => {
  const d = await deviceCall(c, { full: false, turn: "current" });
  const body = await parseBody(c, leaveBody);
  return c.json(await collabRooms.leaveAsMember(d.who, d.workspaceId, d.noteId, body.client_id));
});

export default router;
