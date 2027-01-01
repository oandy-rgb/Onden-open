// The browser version as one of the owner's devices (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.3, batch 11): it pairs, joins and
// exchanges with the owner's server exactly as the desktop app does (services/peerJoin.ts, services/peerExchange.ts, services/peerSchedule.ts, the same code),
// while ONDEN_PEER_TRANSPORT is on in its build (scripts/build-browser.mjs; on by default since 2026-12-19, off only with an explicit off value: services/peerTransportSwitch.ts). What differs here is only the host, and this file is where it
// differs:
//
//   ONE QUEUE        everything the worker runs goes through one queue (browser/queue.ts). An exchange waits for the centre between its database steps, up to
//                    the network's time limits, and must not hold that queue meanwhile: the schedule's job runs its steps through the queue one at a time
//                    (backgroundJobs.ts `ownSteps`, runOnHost), and the page's 「現在同步」 is answered here, outside the queue, with the same steps
//                    (answerOutsideQueue; peerJoin.ts exchangeFromOwnPage). The join screen's other routes run in the queue like any request: pairing is a
//                    short call, and taking the snapshot in must hold everything else back (as taking a file from another device does).
//   MEMORY FIRST     the database is in memory until the save loop wrote it (saveLoop.ts). Where losing a write to a closed tab would cost more than redoing it,
//                    the device makes it durable first (peerJoin.ts useDurableWrites): the turn code it is about to offer (a copy that comes back without it
//                    looks like a second copy to the centre, services/peerTurn.ts), the credential it collected, and the snapshot it took in before the centre
//                    is told the cut. A copy that cannot be kept (a private window, storage full) refuses with `peer_copy_not_kept`, and nothing is sent.
//   A TAB CLOSED MIDWAY   what a closed tab left is picked up at the next open: an offered turn code is offered again (it was kept), a join that finished
//                    here is told to the centre again (its cut was kept), and a bundle the device was taking goes on from its inbox: the device takes a bundle
//                    in segments through the inbox (peerExchange.ts thisDevice → receiveChangeBundle, spine/stampedInbox.ts), and the saved copy holds the
//                    inbox as it was at the last save, so the job that goes on with it (services/stampedJoin.ts startResumingReceivedChangeBundles, the same
//                    one server.ts starts) runs here too: at this open, then every five minutes. Without it a half-taken bundle would refuse every later
//                    exchange (`peer_busy`) for good. A bundle whose pages did not all arrive is given up and the centre sends it again (resumeChangeBundles).
//                    Nothing is pushed as the tab closes (the desktop's last push before quitting has no counterpart: a page cannot wait on the network while
//                    it closes); the next open's first exchange sends it.
//   NOT HERE         the ways back that set the whole database aside on disk (services/peerRejoin.ts) and the duty of running jobs with outside effects
//                    (services/dutyNode.ts): routes/peer.ts mounts them on the desktop only.
//
//   settlePeerSwitch({ temporary })                                      // browser/worker.ts boot(), first: is this worker a device at all
//   startPeerNode({ saveLoop, answerRoom })                              // browser/worker.ts boot(), once the save loop runs
//   const answered = await answerOutsideQueue(method, path);             // browser/worker.ts answer(): a Response, or null for the queue as usual

import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { parseBody } from "../routes/params.js";
import { checkLetGo, letCopyGo } from "../services/peerLetGo.js";
import { runOnHost } from "../backgroundJobs.js";
import { getWorkspaceId } from "../services/workspaceId.js";
import { ownerOf } from "../services/receivedDerivation.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import type { ActorCtx } from "../types.js";
import { setEnvironment, config } from "../config.js";
import { apiOnError } from "../httpError.js";
import { log } from "../logger.js";
import { PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, UNFINISHED_TRANSPORT_TEST, peerTransportOn, transportStartProblem } from "../services/peerAdmission.js";
import { PEER_TRANSPORT_OFF } from "../services/peerTransportSwitch.js";
import { exchangeFromOwnPage, hubScheduleDeps, learnServerRooms, useDurableWrites } from "../services/peerJoin.js";
import { startPeerSchedule } from "../services/peerSchedule.js";
import { startResumingReceivedChangeBundles } from "../services/stampedJoin.js";
import { CodedStatusError } from "../statusError.js";
import { memoryIsStored, type SaveLoop } from "./saveLoop.js";

class CopyNotKept extends CodedStatusError {}

/** The page's 「現在同步」 (routes/peer.ts says what it answers; frontend lib/data/peerPairing.ts syncNow). */
const EXCHANGE_PATH = "/api/peer/hub/exchange";

/** Answered outside the queue, with the backend's own error answers (httpError.ts). */
type OutsideEnv = { Variables: { actor: ActorCtx | null } };
const outsideQueue = new Hono<OutsideEnv>();
outsideQueue.onError(apiOnError);
outsideQueue.post(EXCHANGE_PATH, async (c) => c.json(await exchangeFromOwnPage()));
/** 「改回連著伺服器」 (services/peerLetGo.ts; frontend lib/data/letGo.ts): without a password a check only. It waits for the server, so outside the queue too. */
const LET_GO_PATH = "/api/peer/hub/let-go";
const letGoBody = z.object({ password: z.string().min(1).max(1024).optional() }).strict();

/** Answers one request of a note's live-editing channel, or null when there is no such room. The collab module's `forwardToHub`, handed in by browser/worker.ts:
 *  nothing outside modules/ and the entry files imports a module (test/importCycles.test.ts). */
export type AnswerRoom = (c: Context<OutsideEnv>, run: typeof runOnHost) => Promise<Response | null>;
let roomAnswer: AnswerRoom = async () => null;

/** The note's live-editing channel: the server's room (modules/collab/hubForward.ts, the same as the desktop app's), which waits on the server and holds a
 *  stream open, so never in the queue. The one caller is the owner's own page (browser/localSession.ts), as for 「現在同步」. */
const ROOM_PATHS = "/api/collab/notes/:nodeId/*";
const asOwner: MiddlewareHandler<OutsideEnv> = async (c, next) => {
  c.set("actor", await runOnHost(async () => {
    const workspaceId = await getWorkspaceId();
    return resolveCurrentActor({ id: (await ownerOf(workspaceId)).id, tokenScope: undefined }, workspaceId);
  }));
  await next();
};
outsideQueue.use(ROOM_PATHS, asOwner);
outsideQueue.use(LET_GO_PATH, asOwner);
outsideQueue.post(LET_GO_PATH, async (c) => {
  const { password } = await parseBody(c, letGoBody);
  const actor = c.get("actor")!;
  return c.json(password === undefined ? await checkLetGo(actor, runOnHost) : await letCopyGo(actor, password, runOnHost));
});
outsideQueue.all(ROOM_PATHS, async (c) => (await roomAnswer(c, runOnHost)) ?? c.notFound());

/** Whether this worker is one of the owner's devices now: the switch on in its build, and allowed to start (services/peerAdmission.ts transportStartProblem;
 *  a server stops on that problem, the browser version keeps the switch off and says so in its log instead: a page that does not open helps nobody). */
let on = false;

/**
 * Decide, FIRST in boot() (before anything asks whether a join is offered here: services/joinOffers.ts, which routes/peer.ts asks through the switch), whether this
 * worker is a device: the switch on in its build, the start allowed, and not a temporary session (which keeps nothing). Otherwise the switch is turned off here, so a
 * first open of a build whose switch may not start yet still makes the sample notes. Answers whether it is on.
 *   if (settlePeerSwitch({ temporary })) …
 */
export function settlePeerSwitch({ temporary }: { temporary: boolean }): boolean {
  on = false;
  if (!peerTransportOn()) return false;
  const problem = temporary ? null : transportStartProblem(true, PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, config.is(UNFINISHED_TRANSPORT_TEST.name, UNFINISHED_TRANSPORT_TEST.value));
  if (temporary || problem) {
    if (problem) log.error("peer", problem);
    setEnvironment({ ONDEN_PEER_TRANSPORT: PEER_TRANSPORT_OFF });
    return false;
  }
  on = true;
  return true;
}

/**
 * Make the browser version one of the owner's devices, when settlePeerSwitch said it is one (nothing otherwise): the durable writes, going on with a bundle
 * left in the inbox, and the schedule.
 * Called once from boot(), after the save loop runs and before the page is told the worker is ready.
 *   startPeerNode({ saveLoop, answerRoom: forwardToHub });
 */
export function startPeerNode({ saveLoop, answerRoom }: { saveLoop: SaveLoop; answerRoom: AnswerRoom }): void {
  if (!on) return;
  roomAnswer = answerRoom;
  // inside a queue job (a request, or a step run through runOnHost): the copy is written before this returns
  useDurableWrites(async () => {
    await saveLoop.afterJob();
    await saveLoop.flushInJob();
    if (!memoryIsStored(saveLoop.state())) throw new CopyNotKept(507, "peer_copy_not_kept", "this browser did not keep the copy, so nothing is sent to the server");
  });
  // before the schedule, so a bundle a closed tab left half taken is gone on with before the first exchange asks (one queue: the pass runs first)
  startResumingReceivedChangeBundles();
  startPeerSchedule(hubScheduleDeps);
}

/** The page's request answered outside the queue, or null when it goes through the queue as usual: 「現在同步」 and the live-editing channel while this worker
 *  is a device. Before the page's first read of the notes, the server is asked here (not in the queue) whether its rooms are open. */
export async function answerOutsideQueue(method: string, path: string, request: () => Request): Promise<Response | null> {
  if (!on) return null;
  if (path === "/api/bootstrap") await learnServerRooms(runOnHost);
  const exchanging = method.toUpperCase() === "POST" && (path === EXCHANGE_PATH || path === LET_GO_PATH);
  return exchanging || path.startsWith("/api/collab/") ? outsideQueue.fetch(request()) : null;
}
