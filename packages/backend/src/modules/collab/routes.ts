import { Hono } from "hono";
import { z } from "zod";
import { getWorkspaceId } from "../../db.js";
import { requireActor } from "../../spine/mutate.js";
import { parseBody, parseQuery, uuidParam } from "../../routes/params.js";
import { StatusError } from "../../statusError.js";
import type { ActorCtx } from "../../types.js";
import { collabRooms } from "./rooms.js";
import { serveStream } from "./stream.js";
import { ROOM_LIMITS } from "./limits.js";
import { HANDBACK_MAX_UPDATES } from "@onden/markdown/contract";

// The live-editing channel of a note (experiment, ONDEN_REALTIME_COLLAB=1). Down: one server-sent-event stream per
// editor (a different stream from /api/events/stream, which is blind on purpose and carries no text). Up: POSTs.
// A POST here changes the room's memory, not the note: the note is written by the room through the ordinary save
// (rooms.ts), so nothing here is a write that history, sync or undo would have to know about.
// docs/architecture/realtime-collab.md.
const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

// The reverse proxy caps request bodies before they reach the backend. The room itself applies requestBytes through the
// decoded batch and engine limits, returning collab_behind so an oversized paste falls back to ordinary saving. This route
// deliberately does not add a Hono bodyLimit, because backend body limits are reserved for the upload, CSP report and device-push
// routes and a direct backend request follows the same route contract as the rest of the API.

const clientId = z.string().min(1).max(64);
const position = z.number().int().min(0).max(100_000_000);

const typingBody = z.object({
  client_id: clientId,
  version: z.number().int().min(0),
  updates: z.array(z.object({ changes: z.unknown() })).min(1).max(200),
});
const handBackBody = z.object({
  client_id: clientId,
  version: z.number().int().min(0),
  updates: z.array(z.object({ changes: z.unknown() })).max(HANDBACK_MAX_UPDATES),
});
const cursorBody = z.object({ client_id: clientId, version: z.number().int().min(0), anchor: position, head: position });
const leaveBody = z.object({ client_id: clientId });
const joinBody = z.object({ engines: z.array(z.string().max(32)).max(8).optional() });
const streamQuery = z.object({ client_id: clientId, since: z.coerce.number().int().min(0).optional() });

// POST /api/collab/notes/:nodeId/join → the room's version and text, whether you may edit, and who is there. 409 collab_engine when the
// room runs an engine the page did not say it follows (`engines`).
router.post("/notes/:nodeId/join", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const { engines } = await parseBody(c, joinBody, { optional: true });
  return c.json(await collabRooms.join(actor, await getWorkspaceId(), noteId, () => {}, engines));
});

// GET /api/collab/notes/:nodeId/stream?client_id=… — the editor's stream. A reconnect sends Last-Event-ID.
router.get("/notes/:nodeId/stream", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const workspaceId = await getWorkspaceId();
  const query = parseQuery(c, streamQuery);
  const id = query.client_id;
  // Access is read before the stream opens: a reconnect replays what was typed since, and a person taken off the note gets none of it.
  const held = await collabRooms.admitStream(actor, workspaceId, noteId, id);
  // A reconnecting browser says the last version it saw (Last-Event-ID); the first open says it in the query.
  const lastSeen = c.req.header("Last-Event-ID");
  const since = lastSeen ? z.coerce.number().int().min(0).parse(lastSeen) : query.since ?? null;
  return serveStream(c, held, workspaceId, noteId, id, since);
});

// POST /api/collab/notes/:nodeId/updates — typing made against `version`. Idempotency-Key names the batch: a resend after
// a lost answer gets the same answer and adds nothing. 403 if you may no longer edit; 409 collab_behind if the room cannot
// place it (the editor goes back to ordinary saving).
router.post("/notes/:nodeId/updates", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const body = await parseBody(c, typingBody);
  const key = c.req.header("Idempotency-Key") ?? undefined;
  return c.json(await collabRooms.submit(actor, await getWorkspaceId(), noteId, body.client_id, body.version, body.updates, key));
});

// POST /api/collab/notes/:nodeId/handback — an editor that lost the room gives back what it had not seen confirmed. The room
// drops what it had already taken and stores the rest; { stored: false } when no room here can tell (the editor then asks
// the note itself, lib/data/roomLeave.ts).
router.post("/notes/:nodeId/handback", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const body = await parseBody(c, handBackBody);
  return c.json(await collabRooms.handBack(actor, await getWorkspaceId(), noteId, body.client_id, body.version, body.updates));
});

// POST /api/collab/notes/:nodeId/cursor — where your caret is. Never an edit; ignored when it cannot be placed.
router.post("/notes/:nodeId/cursor", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const body = await parseBody(c, cursorBody);
  const held = await collabRooms.memberOrRefuse(actor, await getWorkspaceId(), noteId, body.client_id);
  if (!held.room.allow(body.client_id, "cursor")) return c.json({ placed: false });
  return c.json({ placed: held.room.setCursor(body.client_id, body.version, body.anchor, body.head) });
});

// POST /api/collab/notes/:nodeId/leave — also sent as a beacon when the page closes.
router.post("/notes/:nodeId/leave", async (c) => {
  const noteId = uuidParam(c, "nodeId");
  const actor = requireActor(c.get("actor"));
  const body = await parseBody(c, leaveBody);
  const workspaceId = await getWorkspaceId();
  try { await collabRooms.memberOrRefuse(actor, workspaceId, noteId, body.client_id); } catch (error) {
    if (error instanceof StatusError && error.status === 409) return c.json({ left: true });
    throw error;
  }
  collabRooms.leave(workspaceId, noteId, body.client_id);
  return c.json({ left: true });
});

export default router;
