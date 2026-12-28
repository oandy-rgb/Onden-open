// On a device that joined a server, /api/collab/notes/:id/* of its own backend is the SERVER's room (/api/peer/collab, peerRoutes.ts), not a room of this
// computer: the people in the room are there. A device never opens a room of its own: not joined, or its switch off, these routes are not there. The page asks its own backend as it always does and cannot tell; the device's credential, turn code and
// exchanges stay behind services/peerJoin.ts hubRooms(). docs/architecture/realtime-collab.md §8.1.
//
// What this file promises the page, on top of what a room promises a browser on the server:
//  - "stored" (a `saved` frame, a hand-back's answer) is said only after an exchange that began once the server had said it, so this device has the text;
//    while exchanges fail the frame waits (the newest one is sent once one goes through), and a `closed` frame does not overtake it; where the server
//    will not take this device until its owner acts, the page is told the room is over, and its hand-back too, instead of being left waiting;
//  - nothing is joined unless the room's text is the text this device shows, after an exchange;
//  - the server is asked only what a server's own room answers a browser (routes.ts, by method and step); anything else is a 404 here;
//  - after a `closed` frame no `saved` follows;
//  - an answer the page would not get from a server's own room is never passed on: the door's refusals read as a room that closed, and a server that did
//    not answer as one (502 with no code, which the page waits out).
//
//    router.use("/notes/:nodeId/*", async (c, next) => (await forwardToHub(c)) ?? next());

import type { Context } from "hono";
import { z } from "zod";
import type { CollabJoin } from "@onden/contract";
import { onBeforePoolEnd } from "../../dbClose.js";
import { log } from "../../logger.js";
import { parseBody, uuidParam } from "../../routes/params.js";
import { holdOpenStream } from "../../routes/sseStream.js";
import { deviceKind } from "../../services/deviceKind.js";
import { deviceRoomsAllowed } from "../../services/deviceRooms.js";
import { getLiveNodeRow } from "../../services/nodeReads.js";
import { hubRooms, joinedHubUrl, type HubRooms } from "../../services/peerJoin.js";
import { straight, type StepRunner } from "../../services/peerSteps.js";
import { shownTextOf } from "../../services/shownBody.js";
import { getWorkspaceId } from "../../services/workspaceId.js";
import { assertMayReachOut, requireOwnerPerson } from "../../spine/authority.js";
import { requireActor } from "../../spine/mutate.js";
import { CodedStatusError, StatusError } from "../../statusError.js";
import type { ActorCtx } from "../../types.js";
import { framesOf, wireOf } from "./room.js";

type Ctx = Context<{ Variables: { actor: ActorCtx | null } }>;

/** The server says it is there every 15 s (rooms.ts heartbeatMs): a stream silent for this long is dead, and the page opens another. */
const SILENT_MS = 45_000;
/** How long a stream asked of an unreachable server is tried before the page is told there is none. A browser's EventSource gives up for good on any
 *  answer but a 200, and a page that waits too long ends its session by itself (session.ts troubleMs), so the waiting is done here. */
const OPEN_MS = 30_000;
const OPEN_AGAIN_MS = 1_000;
/** A `closed` frame waits this long for the exchange that the `saved` before it is waiting for. */
const LAST_SAVED_MS = 10_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000];
const OVER = new TextDecoder().decode(wireOf({ kind: "closed", reason: "replaced" }));

/** The answer for a request on one of the owner's devices, or null on a server, whose own rooms answer. `run`: how this backend's database steps run
 *  (the browser version calls this outside its one queue: browser/peerNode.ts). */
export async function forwardToHub(c: Ctx, run: StepRunner = straight): Promise<Response | null> {
  if (deviceKind() === null) return null;
  if (!deviceRoomsAllowed() || (await run(joinedHubUrl)) === null) return c.notFound();
  const actor = requireActor(c.get("actor"));
  // this backend calls the owner's server for the request: a temporary session never makes it reach out
  assertMayReachOut(actor);
  // asked before anything goes out to the server: the owner of this database, as a person
  await run(() => requireOwnerPerson(actor, "peer_owner_only", "only the owner of this computer's notes edits them with the server's room"));
  const rooms = await hubRooms(run);
  if (!rooms) return c.notFound();
  const noteId = uuidParam(c, "nodeId");
  const step = /\/notes\/[^/]+\/(.*)$/.exec(c.req.path)?.[1] ?? "";
  const path = `/notes/${noteId}/${step}`;
  try {
    // The routes of routes.ts and no others: the server's device door answers more (seal), which a browser on the server cannot ask for.
    switch (`${c.req.method} ${step}`) {
      case "POST join": return await join(c, rooms, actor, noteId, run);
      case "GET stream": return await stream(c, rooms, path);
      case "POST handback": return await handBack(c, rooms, path);
      case "POST updates":
      case "POST cursor":
      case "POST leave": return await relay(c, await post(c, rooms, path));
      default: return c.notFound();
    }
  } catch (error) {
    if (error instanceof CodedStatusError && error.code === "peer_unreachable") return noAnswer();
    throw error;
  }
}

/** What a browser sees of a server that does not answer. No code: the page reads a code as the server's word. */
const noAnswer = () => new Response(null, { status: 502 });
const roomClosed = () => new StatusError(409, "room_closed");

/** The server's answer as this backend's own. */
async function relay(c: Ctx, response: Response): Promise<Response> {
  const text = await response.text().catch(() => null);
  if (text === null) return noAnswer();
  let code: unknown;
  try { code = (JSON.parse(text) as { error?: unknown }).error; } catch { /* not ours: passed on as it is */ }
  if (code === "peer_unreachable" || code === "peer_turn_stale" || code === "peer_busy") return noAnswer();
  // the device itself is refused (removed, a second person, a restored server…). Never a 401: the page would take it for its own sign-in running out.
  if (response.status === 401 || (typeof code === "string" && code.startsWith("peer_"))) {
    log.info("collab", "the server refused this device a live-editing request", { code, status: response.status });
    throw roomClosed();
  }
  return new Response(text, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "application/json" } });
}

async function post(c: Ctx, rooms: HubRooms, path: string): Promise<Response> {
  const json = await parseBody(c, z.record(z.string(), z.unknown()));
  const key = c.req.header("Idempotency-Key");
  return rooms.request(path, { method: "POST", json, headers: key === undefined ? {} : { "Idempotency-Key": key } });
}

/** A hand-back is followed by the page writing, or reading, this device's note: it must first hold what the server holds, whatever the answer was. */
async function handBack(c: Ctx, rooms: HubRooms, path: string): Promise<Response> {
  const response = await post(c, rooms, path);
  const got = await rooms.exchange();
  // the server will not take this device until its owner does something: waiting would not end, so the room reads as closed
  if (got === "refused") throw roomClosed();
  if (got !== "done") return noAnswer();
  return relay(c, response);
}

async function join(c: Ctx, rooms: HubRooms, actor: ActorCtx, noteId: string, run: StepRunner): Promise<Response> {
  const { engines } = await parseBody(c, z.object({ engines: z.array(z.string().max(32)).max(8).optional() }), { optional: true });
  if ((await rooms.exchange()) !== "done") throw roomClosed();
  /** The text this device shows of the note, or null when it shows no such note. */
  const shown = () => run(async () => {
    const workspaceId = await getWorkspaceId();
    return await getLiveNodeRow(actor, workspaceId, noteId) ? shownTextOf(workspaceId, noteId) : null;
  });
  if ((await shown()) === null) throw new StatusError(404, "note not found");
  const response = await rooms.join(`/notes/${noteId}/join`, engines ? { engines } : {});
  if (!response.ok) return relay(c, response);
  const joined = await response.json().catch(() => null) as CollabJoin | null;
  if (!joined) return noAnswer();
  // the room's text becomes the page's: where it is not what this device has (typing not stored there yet, two versions here, a save made meanwhile), the
  // page would carry one side's words into the other, so it goes on editing the ordinary way
  if (joined.doc !== (await shown())) {
    await rooms.request(`/notes/${noteId}/leave`, { method: "POST", json: { client_id: joined.client_id } }).catch(() => undefined);
    throw roomClosed();
  }
  // this computer keeps its own copy of the note: the page is told, and writes it only as that allows
  return c.json({ ...joined, own_copy: true } satisfies CollabJoin);
}

/** The streams open now, by the function that ends each, and the work of theirs that writes to this database (an exchange takes what the server has). */
const open = new Set<() => void>();
const writing = new Set<Promise<unknown>>();
function tracked<T>(work: Promise<T>): Promise<T> {
  writing.add(work);
  void work.finally(() => writing.delete(work));
  return work;
}
/** Closing the database (dbClose.ts): every stream ends, then what they were writing is waited for. */
onBeforePoolEnd("collab-hub-streams", {
  pending: () => open.size + writing.size,
  drain: async () => {
    for (const end of [...open]) end();
    await Promise.allSettled([...writing]);
  },
});

/** The server's stream, asked again while the server does not answer and the page still waits. */
async function openStream(c: Ctx, rooms: HubRooms, path: string, abort: AbortController): Promise<Response> {
  const last = c.req.header("Last-Event-ID");
  const giveUp = Date.now() + OPEN_MS;
  const late = setTimeout(() => abort.abort(), OPEN_MS);
  try {
    for (;;) {
      try {
        // a page that left is not asked a stream for: the request is aborted with it, also between two tries
        return await rooms.request(`${path}${new URL(c.req.url).search}`, {
          method: "GET", signal: AbortSignal.any([abort.signal, c.req.raw.signal]), headers: last === undefined ? {} : { "Last-Event-ID": last },
        });
      } catch (error) {
        const unreachable = error instanceof CodedStatusError && error.code === "peer_unreachable";
        if (!unreachable || c.req.raw.signal.aborted || Date.now() + OPEN_AGAIN_MS >= giveUp) throw error;
        await new Promise((resolve) => setTimeout(resolve, OPEN_AGAIN_MS));
      }
    }
  } finally {
    clearTimeout(late);
  }
}

async function stream(c: Ctx, rooms: HubRooms, path: string): Promise<Response> {
  const abort = new AbortController();
  const response = await openStream(c, rooms, path, abort);
  if (!response.ok || !response.body) return relay(c, response);
  const reader = response.body.getReader();
  return holdOpenStream(c, ({ stream: page, close, isClosed, onClose }) => {
    open.add(close);
    onClose(() => { open.delete(close); abort.abort(); });
    const send = async (frame: string) => { if (!isClosed()) await page.write(frame); };
    const saved = savedGate(rooms, send, isClosed, async () => { await send(OVER); close(); });
    let silent: ReturnType<typeof setTimeout> | undefined;
    const heard = () => { clearTimeout(silent); silent = setTimeout(() => abort.abort(), SILENT_MS); };
    const pump = async () => {
      const decoder = new TextDecoder();
      let text = "";
      heard();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        heard();
        const arrived = framesOf(text + decoder.decode(value, { stream: true }));
        text = arrived.rest;
        for (const { block, frame } of arrived.blocks) {
          if (frame?.kind === "saved") { saved.hold(frame.version, block); continue; }
          // the last thing said of the room: what still waits has its one wait first, unless this device is no longer let in
          if (frame?.kind === "closed") await saved.settle(frame.reason === "removed" ? 0 : LAST_SAVED_MS);
          await page.write(block);
        }
      }
    };
    // the server's stream ending, or breaking, ends the page's: it opens another, and the room replays what it missed
    void tracked(pump()
      .catch((error: unknown) => { if (!abort.signal.aborted) log.info("collab", "the server's live-editing stream broke", { err: error }); })
      .then(() => saved.settle(LAST_SAVED_MS))
      .finally(() => { clearTimeout(silent); close(); }));
  });
}

/** Holds the room's `saved` frames until this device has what they speak of. One exchange at a time, begun after the newest frame it lets through; a failed
 *  one is tried again, and only the newest frame is ever sent, so they reach the page in order. */
function savedGate(rooms: HubRooms, send: (block: string) => Promise<void>, over: () => boolean, refused: () => Promise<void>) {
  let newest = { version: 0, block: "" };
  let told = 0;
  let ending = false;
  let settled: Promise<void> | null = null;
  let stopped = false;
  let running: Promise<void> | null = null;
  let wake: () => void = () => undefined;
  const run = async () => {
    for (let failed = 0; newest.version > told && !stopped && !over();) {
      const asked = newest;
      const got = await rooms.exchange();
      if (stopped) return;
      if (got === "refused") { stopped = true; await refused(); return; }
      if (got === "done") {
        failed = 0;
        await send(asked.block);
        told = asked.version;
        continue;
      }
      if (ending) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RETRY_MS[Math.min(failed++, RETRY_MS.length - 1)]);
        timer.unref?.();
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  };
  const start = () => {
    running ??= tracked(run()
      .catch((error: unknown) => log.warn("collab", "a saved frame could not be passed on", { err: error }))
      // a frame held between the run's last look and here would otherwise wait for the next one
      .finally(() => { running = null; if (!ending && !stopped && newest.version > told && !over()) start(); }));
  };
  const lastTry = async (ms: number) => {
    if (ms > 0 && newest.version > told && !over()) {
      ending = true;
      wake();
      start();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([running, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
      clearTimeout(timer);
    }
    stopped = true;
    wake();
  };
  return {
    hold(version: number, block: string): void {
      if (version <= newest.version) return;
      newest = { version, block };
      start();
    },
    /** The room or the stream is about to end: one more try, at once, for what still waits, waited for at most `ms`. After it no frame is ever sent,
     *  however late an exchange ends; asked again, it is the same wait. */
    settle: (ms: number): Promise<void> => (settled ??= lastTry(ms)),
  };
}
