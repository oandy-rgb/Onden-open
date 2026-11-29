import { Hono } from "hono";
import { z } from "zod";
import { DEVICE_NAME_MAX } from "@onden/markdown";
import { clientAddress } from "../authClientIp.js";
import { requirePerson } from "../spine/authority.js";
import { requireActor } from "../spine/mutate.js";
import { FRESH_PROOF_HEADER } from "../services/freshProof.js";
import { collectCredential, confirmPairing, peerSnapshot, peerTransportOn, PEER_KINDS, readPairingRequest, recordJoined, requestPairing, requirePeer } from "../services/peerAdmission.js";
import { cancelPairing, collectOnce, isDesktopBackend, joinHub, joinScreenState, startPairing } from "../services/peerJoin.js";
import type { ActorCtx, PeerCtx } from "../types.js";
import { parseBody, uuidParam } from "./params.js";

// /api/peer: the owner's own devices joining each other (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.8). Every route is one service call.
// While ONDEN_PEER_TRANSPORT is off, none of them answers (404, as for a path that does not exist).
//
// WHO MAY CALL WHAT (the security boundary; app.ts resolves the credentials, the services check them again):
//   on the centre
//     POST /pair/request                anyone who can reach this server (a public path): writes one request that runs out in 10 minutes, nothing else
//     POST /pair/collect                anyone holding the request id AND the device's secret S (a public path): its credential, while it is unused
//     GET  /pair/:requestId             the owner's sign-in: the request's name, kind and time left (never its six digits)
//     POST /pair/:requestId/confirm     the owner's sign-in, the six digits the device shows, and a fresh confirmation (purpose admit_node): admits the device
//     GET  /snapshot                    a device credential, before the device joined: the whole workspace, as a snapshot
//     POST /joined                      a device credential: the cut it joined at
//   on the device (the desktop app's join screen; the owner of this database; not mounted on a server at all)
//     GET /hub, POST /hub/pair, POST /hub/collect, POST /hub/join, POST /hub/cancel
// A device credential reaches only the two device routes above: app.ts refuses it everywhere outside /api/peer (401), and every other route here asks for
// `actor`, which is null for it. A person's sign-in never reaches the two device routes (`requirePeer`: 403), nor does an AI's token or a temporary session,
// which are also refused on the two public paths (requirePerson): what they may do is decided by their own rules, never by a path being public.

type Variables = { actor: ActorCtx | null; peer?: PeerCtx | null };
const router = new Hono<{ Variables: Variables }>();

router.use("*", async (c, next) => {
  if (!peerTransportOn()) return c.notFound();
  c.header("Cache-Control", "no-store");
  return next();
});

/** A public path is anonymous; a credential that came with it must still be a person's (a token or a temporary session is refused as everywhere). */
const anonymousOrPerson = (actor: ActorCtx | null) => { if (actor) requirePerson(actor, "peer_pairing"); };

// the name is trimmed before it is held to DEVICE_NAME_MAX (services/peerAdmission.ts requestPairing), so the body may carry the spaces around it
const requestBody = z.object({
  node: z.string().max(64), kind: z.enum(PEER_KINDS), name: z.string().max(DEVICE_NAME_MAX * 2), secretHash: z.string().max(64),
}).strict();
router.post("/pair/request", async (c) => {
  anonymousOrPerson(c.get("actor"));
  return c.json(await requestPairing(await parseBody(c, requestBody), clientAddress(c.req.raw.headers)));
});

const collectBody = z.object({ requestId: z.string().max(64), secret: z.string().max(256) }).strict();
router.post("/pair/collect", async (c) => {
  anonymousOrPerson(c.get("actor"));
  const { requestId, secret } = await parseBody(c, collectBody);
  return c.json(await collectCredential(requestId, secret));
});

router.get("/pair/:requestId", async (c) => {
  return c.json(await readPairingRequest(requireActor(c.get("actor")), uuidParam(c, "requestId")));
});

const confirmBody = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
router.post("/pair/:requestId/confirm", async (c) => {
  const { code } = await parseBody(c, confirmBody);
  return c.json(await confirmPairing(requireActor(c.get("actor")), uuidParam(c, "requestId"), code, c.req.header(FRESH_PROOF_HEADER)));
});

router.get("/snapshot", async (c) => {
  const stream = await peerSnapshot(requirePeer(c.get("peer"), c.get("actor")));
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
});

const joinedBody = z.object({ cut: z.number().int().min(0) }).strict();
router.post("/joined", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  const { cut } = await parseBody(c, joinedBody);
  await recordJoined(peer, cut);
  return c.json({ joined: true });
});

// the join screen's routes exist only on a device (the desktop app, decided when this file is loaded); a server is a centre and does not have them
if (isDesktopBackend()) {
  router.get("/hub", async (c) => c.json(await joinScreenState(requireActor(c.get("actor")))));

  const pairBody = z.object({ hubUrl: z.string().max(400), name: z.string().min(1).max(DEVICE_NAME_MAX) }).strict();
  router.post("/hub/pair", async (c) => c.json(await startPairing(requireActor(c.get("actor")), await parseBody(c, pairBody))));
  router.post("/hub/collect", async (c) => c.json(await collectOnce(requireActor(c.get("actor")))));
  router.post("/hub/join", async (c) => c.json(await joinHub(requireActor(c.get("actor")))));
  router.post("/hub/cancel", async (c) => {
    await cancelPairing(requireActor(c.get("actor")));
    return c.json({ cancelled: true });
  });
}

export default router;
