import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { isMediaId, MAX_MEDIA_REQUEST_BYTES } from "@onden/markdown";
import { extname } from "node:path";
import { requirePerson } from "../spine/authority.js";
import { requireActor } from "../spine/mutate.js";
import { FRESH_PROOF_HEADER } from "../services/freshProof.js";
import { centreNode, collectCredential, confirmPairing, listMyDevices, listMyDevicesForDevice, peerSnapshot, peerTransportOn, PEER_KINDS, readPairingRequest, recordJoined, removeMyDevice, removeMyDeviceForDevice, renameMyDevice, requestPairing, requirePeer } from "../services/peerAdmission.js";
import { answerChunks, answerHave, assertMediaMayTravel, answerPull, peerCentre, PEER_PUSH_MAX_BYTES, pushTooLarge, takeGivenChunks, takePush } from "../services/peerExchange.js";
import type { HistoryItem } from "../spine/historyLayer.js";
import { cancelPairing, collectOnce, deviceKind, exchangeNow, hubDevices, joinHub, joinScreenState, removeHubDevice, requireDeviceOwner, startPairing } from "../services/peerJoin.js";
import { offerJoinHere } from "../services/joinOffers.js";
import { dutyState, takeDuty, takeDutyBack } from "../services/dutyNode.js";
import { differenceOf, finishDifferences, leaveForRejoin, listDifferences, putBack } from "../services/peerRejoin.js";
import type { WirePage } from "../spine/bundlePieces.js";
import type { ActorCtx, PeerCtx } from "../types.js";
import { mediaIdParam, parseBody, uuidParam } from "./params.js";
import { keepIfAbsent, manifestFor, referencedAmong } from "../services/workspaceMedia.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { MIME, capFor } from "../services/mediaStore.js";
import { sha256Hex } from "../utils.js";
import { CodedStatusError } from "../statusError.js";

// /api/peer: the owner's own devices joining each other (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.8). Every route is one service call.
// The transport is on unless ONDEN_PEER_TRANSPORT is explicitly "0" or "off" (services/peerTransportSwitch.ts; the owner decided on 2026-12-19 that it is on by default
// everywhere). While it is off, none of them answers (404, as for a path that does not exist).
//
// WHO MAY CALL WHAT (the security boundary; app.ts resolves the credentials, the services check them again):
//   on the centre
//     POST /pair/request                anyone who can reach this server (a public path): writes one request that runs out in 10 minutes, nothing else
//     POST /pair/collect                anyone holding the request id AND the device's secret S (a public path): its credential, while it is unused
//     GET  /node                        anyone who can reach this server (a public path): this server's node id, which a device whose credential stopped
//                                       working asks to tell "removed" from "this server was restored from a backup" (§3.6); it opens nothing
//     GET  /pair/:requestId             the owner's sign-in: the request's name, kind and time left (never its six digits)
//     POST /pair/:requestId/confirm     the owner's sign-in, the six digits the device shows, and a fresh confirmation (purpose admit_node): admits the device
//     GET  /snapshot                    a device credential, before the device joined: the whole workspace, as a snapshot
//     POST /joined                      a device credential: the cut it joined at
//     POST /have, /pull, /push          a device credential, after it joined: one exchange (services/peerExchange.ts; each writes the device's turn code, so POST)
//     GET /devices, PATCH /devices/:id, DELETE /devices/:id
//                                       the owner's sign-in: the list of the owner's devices, a device's name, removing a device (services/peerAdmission.ts)
//     POST /owner-devices, POST /owner-devices/:id/remove
//                                       a device credential: the same list of the owner's devices; removing one also needs the owner's password of this server
//                                       in the body, checked as a fresh confirmation (purpose remove_device: counted, locked after wrong ones)
//     GET /duty                         the owner's sign-in: where the jobs with outside effects run (services/dutyNode.ts; on a device too)
//     POST /devices/:id/duty-back       the owner's sign-in: run them on this server again, whatever that device last said (services/dutyNode.ts takeDutyBack)
//   on the device (the join screen of the desktop app or the browser version; the owner of this database; not mounted on a server at all)
//     GET /hub, POST /hub/pair, POST /hub/collect, POST /hub/join, POST /hub/cancel, POST /hub/exchange (one exchange with the centre, 「現在同步」; the browser
//                                       version's worker answers this one itself, outside its one queue: browser/peerNode.ts)
//     GET /hub/devices, POST /hub/devices/:id/remove
//                                       the centre's list of the owner's devices, and removing one there: the owner's password of the centre is forwarded once
//   on the desktop app only (they set the database aside on disk, or move jobs that need a server)
//     POST /hub/pair with `rebuilt`     route A of §3.6: pair as joined with a server rebuilt from this computer's snapshot file (`understood`: the warning confirmed)
//     POST /hub/leave                   route B of §3.6 and §3.5: keep this computer's notes, clear it at the next start, join again (services/peerRejoin.ts)
//     GET /hub/differences, GET /hub/differences/:id, POST /hub/differences/:id/put-back, POST /hub/differences/done
//                                       after joining again: the notes that differ from before the clearing, both texts, 「放回這一份」, finished looking
//     POST /hub/duty                    move the jobs with outside effects here, or back to the server (services/dutyNode.ts)
// A device credential reaches only the device routes above: app.ts refuses it everywhere outside /api/peer (401), and every other route here asks for
// `actor`, which is null for it. A person's sign-in never reaches the device routes (`requirePeer`: 403), nor does an AI's token or a temporary session,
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
  return c.json(await requestPairing(await parseBody(c, requestBody), c.req.raw.headers));
});

const collectBody = z.object({ requestId: z.string().max(64), secret: z.string().max(256) }).strict();
router.post("/pair/collect", async (c) => {
  anonymousOrPerson(c.get("actor"));
  const { requestId, secret } = await parseBody(c, collectBody);
  return c.json(await collectCredential(requestId, secret));
});

router.get("/node", async (c) => {
  anonymousOrPerson(c.get("actor"));
  return c.json({ node: await centreNode() });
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

// One exchange (services/peerExchange.ts): every request carries the device's current turn code and the next one it kept (§3.7); the service checks the switch,
// the device's record and A1–A6 again, so these routes only shape the body. A refusal answers its code (httpError.ts), and nothing was read for the device or written.
const turnFields = { turn: z.string().max(64).nullable(), next: z.string().max(64) };
// `duty`: whether the device holds the jobs with outside effects (services/dutyNode.ts)
const haveBody = z.object({ ...turnFields, duty: z.boolean().optional() }).strict();
router.post("/have", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  return c.json(await answerHave(peer, peerCentre, await parseBody(c, haveBody)));
});

// what the device holds, per label and origin (spine/stampedBundle.ts normalizeHave checks it further); `layer`: only "changes" is exchanged
// `pieces`: the device joins units cut into pieces (spine/bundlePieces.ts)
const pullBody = z.object({ ...turnFields, have: z.record(z.string(), z.record(z.string(), z.number())), layer: z.string().max(32).optional(), pieces: z.boolean().optional() }).strict();
router.post("/pull", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  return c.json(await answerPull(peer, peerCentre, await parseBody(c, pullBody)));
});

// the pages of the device's bundle; their header and items are checked by bundleOf and receiveChangeBundle (the inbox), the one way a bundle is taken. The body
// is bounded before it is read (PEER_PUSH_MAX_BYTES, the bound nginx holds /api/ to): larger is 413 `peer_push_too_large`, with nothing read, kept or noted
// a page carries items, or one piece of a unit
const pageShape = z.union([
  z.object({ page: z.number().int(), items: z.array(z.unknown()) }).passthrough(),
  z.object({ page: z.number().int(), piece: z.object({}).passthrough() }).passthrough(),
]);
// `more`: further requests of this push follow (spine/pushRequests.ts)
const pushBody = z.object({ ...turnFields, pages: z.array(pageShape), layer: z.string().max(32).optional(), more: z.boolean().optional() }).strict();
router.post("/push", bodyLimit({
  maxSize: PEER_PUSH_MAX_BYTES,
  onError: () => { throw pushTooLarge(null); },
}), async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  const body = await parseBody(c, pushBody);
  return c.json(await takePush(peer, peerCentre, { ...body, pages: body.pages as unknown as WirePage[] }));
});

// the chunks of drawing versions (history-replication §3.4: a bundle carries a drawing's manifest, its chunks come by hash): the device asks for those it lacks after a
// pull, and gives those the centre lacks after a push; answerChunks / takeGivenChunks check the request further, takeHistoryChunks checks every chunk against its hash
const chunksBody = z.object({ ...turnFields, want: z.array(z.object({ noteId: z.string().max(64), hash: z.string().max(64) }).strict()).max(2_000) }).strict();
router.post("/chunks", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  return c.json(await answerChunks(peer, peerCentre, await parseBody(c, chunksBody)));
});
const giveBody = z.object({ ...turnFields, items: z.array(z.unknown()).max(2_000) }).strict();
router.post("/chunks/give", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  const body = await parseBody(c, giveBody);
  return c.json(await takeGivenChunks(peer, peerCentre, { ...body, items: body.items as unknown as HistoryItem[] }));
});

// Media is a separate, best-effort rail after the stamped bundle. It is scoped
// to ids this workspace refers to (services/workspaceMedia.ts) and authenticated with
// the same device credential as the exchange, and under the exchange's own conditions (assertMediaMayTravel: the manifest asks all of them, each file the device's record and that the owner is the only person). Bytes are checksum-verified by the receiving
// side, and a file that is already stored is never replaced: a PUT of other bytes is a 409.
const mediaManifestBody = z.object({ names: z.array(z.string()).refine((names) => names.length <= 4_000, "too many media names") }).strict();
const mediaMissing = () => { throw new CodedStatusError(404, "not_found", "media file not found"); };
/** The file a GET or PUT names, when the device may be given it (assertMediaMayTravel, without the whole-workspace scope: a sync asks for many) and this workspace refers to it. */
async function referencedFile(c: Context): Promise<string> {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  await assertMediaMayTravel(peer, peerCentre, { full: false });
  const filename = mediaIdParam(c, "filename");
  if (!(await referencedAmong(peer.workspaceId, [filename])).has(filename)) return mediaMissing();
  return filename;
}
router.post("/media/manifest", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  await assertMediaMayTravel(peer, peerCentre, { full: true });
  const { names } = await parseBody(c, mediaManifestBody);
  return c.json(await manifestFor(peer.workspaceId, names));
});

router.get("/media/:filename", async (c) => {
  const filename = await referencedFile(c);
  const bytes = await mediaFiles().read(filename);
  if (!bytes) return mediaMissing();
  return new Response(new Uint8Array(bytes), { headers: { "content-type": "application/octet-stream", "content-length": String(bytes.byteLength), "cache-control": "no-store" } });
});

router.put("/media/:filename", bodyLimit({ maxSize: MAX_MEDIA_REQUEST_BYTES, onError: () => { throw new CodedStatusError(413, "file_too_large", "media too large"); } }), async (c) => {
  const filename = await referencedFile(c);
  const ext = extname(filename).toLowerCase();
  const cap = capFor(ext);
  if (!MIME[ext] || cap <= 0) throw new CodedStatusError(422, "unsupported_type", "unsupported media type");
  const bytes = new Uint8Array(await c.req.raw.arrayBuffer());
  if (bytes.byteLength > cap) throw new CodedStatusError(413, "file_too_large", "media too large");
  const expectedSize = Number(c.req.header("x-onden-media-size"));
  const expectedHash = c.req.header("x-onden-media-sha256");
  if (!Number.isSafeInteger(expectedSize) || expectedSize !== bytes.byteLength || !expectedHash || sha256Hex(bytes) !== expectedHash) {
    throw new CodedStatusError(422, "media_checksum_mismatch", "media checksum mismatch");
  }
  const kept = await keepIfAbsent(filename, bytes);
  if (kept === "differs") throw new CodedStatusError(409, "media_differs", "a different file of this name is already stored");
  return c.json({ stored: kept === "stored" });
});
// Settings › My devices on the server's page (services/peerAdmission.ts): the owner's sign-in only (the services ask requireOwnerPerson).
router.get("/devices", async (c) => c.json({ devices: await listMyDevices(requireActor(c.get("actor"))) }));
// the name is trimmed before it is held to DEVICE_NAME_MAX (renameMyDevice), so the body may carry the spaces around it
const renameBody = z.object({ name: z.string().max(DEVICE_NAME_MAX * 2) }).strict();
router.patch("/devices/:id", async (c) => {
  const { name } = await parseBody(c, renameBody);
  return c.json(await renameMyDevice(requireActor(c.get("actor")), uuidParam(c, "id"), name));
});
router.delete("/devices/:id", async (c) => c.json(await removeMyDevice(requireActor(c.get("actor")), uuidParam(c, "id"))));
// The same list asked by one of the owner's devices with its credential, and removing one with the owner's password of this server
// (services/peerAdmission.ts listMyDevicesForDevice, removeMyDeviceForDevice): Settings › My devices on a device, where no sign-in of this server exists.
router.post("/owner-devices", async (c) => c.json({ devices: await listMyDevicesForDevice(requirePeer(c.get("peer"), c.get("actor"))) }));
const removeForDeviceBody = z.object({ password: z.string().min(1).max(1024) }).strict();
router.post("/owner-devices/:id/remove", async (c) => {
  const peer = requirePeer(c.get("peer"), c.get("actor"));
  const { password } = await parseBody(c, removeForDeviceBody);
  return c.json(await removeMyDeviceForDevice(peer, uuidParam(c, "id"), password));
});
router.get("/duty", async (c) => c.json(await dutyState(requireActor(c.get("actor")))));
router.post("/devices/:id/duty-back", async (c) => c.json(await takeDutyBack(requireActor(c.get("actor")), uuidParam(c, "id"))));

// the join screen's routes exist only on a device (the desktop app or the browser version, decided when this file is loaded); a server is a centre and does not have them
const device = deviceKind();
if (device) {
  // the screen offers a join while the switch is on: an empty database then makes nothing on its own (services/stampedJoin.ts, the head of that file)
  offerJoinHere(peerTransportOn);
  router.get("/hub", async (c) => c.json(await joinScreenState(requireActor(c.get("actor")))));

  // `rebuilt` (route A of §3.6) is refused unless `understood` is true: the owner confirmed the warning (services/peerJoin.ts startPairing)
  const pairBody = z.object({ hubUrl: z.string().max(400), name: z.string().min(1).max(DEVICE_NAME_MAX), rebuilt: z.boolean().optional(), understood: z.boolean().optional() }).strict();
  router.post("/hub/pair", async (c) => c.json(await startPairing(requireActor(c.get("actor")), await parseBody(c, pairBody))));
  router.post("/hub/collect", async (c) => c.json(await collectOnce(requireActor(c.get("actor")))));
  router.post("/hub/join", async (c) => c.json(await joinHub(requireActor(c.get("actor")))));
  router.post("/hub/exchange", async (c) => c.json(await exchangeNow(requireActor(c.get("actor")))));
  // Settings › My devices on a device: the centre's list, and removing one there with the owner's password of the centre (services/peerJoin.ts hubDevices)
  router.get("/hub/devices", async (c) => c.json({ devices: await hubDevices(requireActor(c.get("actor"))) }));
  router.post("/hub/devices/:id/remove", async (c) => {
    // who is asking before what they sent
    const actor = requireActor(c.get("actor"));
    await requireDeviceOwner(actor);
    const { password } = await parseBody(c, removeForDeviceBody);
    return c.json(await removeHubDevice(actor, uuidParam(c, "id"), password));
  });
  router.post("/hub/cancel", async (c) => {
    await cancelPairing(requireActor(c.get("actor")));
    return c.json({ cancelled: true });
  });
}
if (device === "desktop") {
  router.post("/hub/leave", async (c) => c.json(await leaveForRejoin(requireActor(c.get("actor")))));
  router.get("/hub/differences", async (c) => c.json({ differences: await listDifferences(requireActor(c.get("actor"))) }));
  router.post("/hub/differences/done", async (c) => c.json(await finishDifferences(requireActor(c.get("actor")))));
  router.get("/hub/differences/:id", async (c) => c.json(await differenceOf(requireActor(c.get("actor")), uuidParam(c, "id"))));
  // `shownNow`: the text the page showed as this computer's now (null: the note was not here), the base of the write
  const putBackBody = z.object({ shownNow: z.string().max(5_000_000).nullable() }).strict();
  router.post("/hub/differences/:id/put-back", async (c) => c.json(await putBack(requireActor(c.get("actor")), uuidParam(c, "id"), await parseBody(c, putBackBody))));
  const dutyBody = z.object({ here: z.boolean() }).strict();
  router.post("/hub/duty", async (c) => c.json(await takeDuty(requireActor(c.get("actor")), (await parseBody(c, dutyBody)).here)));
}

export default router;
