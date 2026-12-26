import type { Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { watchActorWhileHeld } from "../services/heldActor.js";
import type { ActorCtx } from "../types.js";

/** A server-sent-events response held open until `close()` or the client leaves:
 *  no proxy buffering, and the stream's own `onAbort` closes it. `setup` registers
 *  its writers and, via `onClose`, its cleanup; it may await before the stream is held.
 *  The stream is only as long-lived as the identity it was opened by: when the request's actor is gone (removed, its
 *  token revoked or run out, its temporary session ended) it closes within HELD_ACTOR_RECHECK_MS, so no entry checks
 *  that itself (services/heldActor.ts). The close carries no frame: the client reconnects and is answered 401.
 *  `ownsIdentity`: the stream's owner already looks at who it holds and says why it closes (a collab room closes with a
 *  `closed` frame carrying the reason), so this one does not look a second time. */
export function holdOpenStream(
  c: Context,
  setup: (handle: { stream: SSEStreamingApi; close: () => void; isClosed: () => boolean; onClose: (cleanup: () => void) => void }) => void | Promise<void>,
  options: { ownsIdentity?: boolean } = {},
) {
  c.header("X-Accel-Buffering", "no");
  const response = streamSSE(c, async (stream) => {
    let closed = false;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const cleanups: Array<() => void> = [];
    const close = () => {
      if (closed) return;
      closed = true;
      for (const cleanup of cleanups) cleanup();
      release();
    };
    stream.onAbort(close);
    const actor = c.get("actor") as ActorCtx | null | undefined;
    if (actor && !options.ownsIdentity) cleanups.push(watchActorWhileHeld(actor, close));
    await setup({ stream, close, isClosed: () => closed, onClose: (cleanup) => { cleanups.push(cleanup); } });
    await held;
  });
  // Set on the response: streamSSE puts its own "no-cache" on it, which would let a browser keep what the stream carried.
  response.headers.set("Cache-Control", "no-store");
  return response;
}
