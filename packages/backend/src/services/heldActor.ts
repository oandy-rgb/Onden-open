// A response held open (a stream) outlives the check that let it in. This is the one place that keeps asking whether the
// identity it was opened by still holds, so no stream writes that look itself: routes/sseStream.ts gives every held-open
// stream one (the account event channel, an AI answer's live preview), except a stream whose owner already answers for
// its members (a collab room, which closes with a reason frame). A long poll that answers once asks the same question
// itself, before it answers (routes/mcpSessions.ts); both go through actorStillCurrent.

import { isPoolClosing, onBeforePoolEnd } from "../dbClose.js";
import { log } from "../logger.js";
import { actorStillCurrent, credentialKey } from "../spine/currentActor.js";
import type { ActorCtx } from "../types.js";

/** How long after one look at an identity the next one starts: one read per identity per 5 s whatever flows through its streams
 *  (not one per realtime tick, not one per tab). A frame can leave up to this long after the identity ended. */
const HELD_ACTOR_RECHECK_MS = 5_000;

/** One look-out per distinct credential (a person's tabs share theirs): its listeners are the streams it holds. */
type Watch = { actor: ActorCtx; listeners: Set<() => void>; timer: ReturnType<typeof setTimeout> | null; looking: Promise<void> | null };
const watches = new Map<string, Watch>();

onBeforePoolEnd("held-actor-watch", {
  pending: () => watches.size,
  drain: async () => {
    const all = [...watches.values()];
    watches.clear();
    for (const watch of all) if (watch.timer) clearTimeout(watch.timer);
    await Promise.allSettled(all.map((watch) => watch.looking));
  },
});

const keyOf = (actor: ActorCtx) => credentialKey(actor.id, actor.tokenScope?.tokenId);

/** The next look starts only after the last one ended (a slow database never piles looks up); the first one is at a random
 *  moment inside the interval, so credentials that opened together are not all asked on one tick. */
function arm(key: string, watch: Watch, delayMs: number): void {
  watch.timer = setTimeout(() => {
    watch.timer = null;
    watch.looking = look(key, watch).finally(() => { watch.looking = null; });
  }, delayMs);
  watch.timer.unref();
}

async function look(key: string, watch: Watch): Promise<void> {
  // A look that fails for another reason (the database is down) leaves the streams as they are.
  const current = await actorStillCurrent(watch.actor).catch(() => true);
  if (watches.get(key) !== watch) return; // everyone left, or the database is closing
  if (current) { arm(key, watch, HELD_ACTOR_RECHECK_MS); return; }
  watches.delete(key);
  for (const gone of [...watch.listeners]) {
    // One stream failing to close must not leave the others open, nor become an unhandled rejection.
    try { gone(); } catch (error) { log.warn("heldActor", "closing a stream whose identity is gone failed", { err: error }); }
  }
  watch.listeners.clear();
}

/** Call `onGone` (once) when `actor` is no longer current: removed, its token revoked or run out, its temporary session ended.
 *  Returns the function that stops watching (the last one out stops the look-out).
 *  Example: onClose(watchActorWhileHeld(actor, close)). */
export function watchActorWhileHeld(actor: ActorCtx, onGone: () => void): () => void {
  // Once the pool is closing the drain has already run: a look-out armed now would never be cleared and would read a pool that is ending.
  if (isPoolClosing()) return () => {};
  const key = keyOf(actor);
  let watch = watches.get(key);
  if (!watch) {
    watch = { actor, listeners: new Set(), timer: null, looking: null };
    watches.set(key, watch);
    arm(key, watch, Math.random() * HELD_ACTOR_RECHECK_MS);
  }
  const mine = watch;
  mine.listeners.add(onGone);
  return () => {
    mine.listeners.delete(onGone);
    if (mine.listeners.size === 0 && watches.get(key) === mine) {
      watches.delete(key);
      if (mine.timer) clearTimeout(mine.timer);
    }
  };
}
