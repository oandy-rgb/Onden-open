// Which queued writes a live page is sending itself.
//
// Every save is a queue row from the moment it is made (writeQueue.recordWrite): the row is its durable copy, so a
// page killed at any instant leaves it queued. While the page that made it lives, the row is that page's to send, in
// its own write lane: this page's drain stops at it (it is next in the lane), and so does ANOTHER live tab's, because
// each such write holds a Web Lock named by its key. The lock is let go when the page has sent it, given it to the
// queue (a failure: then any tab's drain sends it), or died (the browser releases a dead page's locks). A drain that
// stopped at another tab's row drains again once that lock is free.
import { endTypingMarks } from "../typingMarks";
import { endTabLocks, heldLockNames, holdLockUntilReleased, whenLockFree } from "../webLock";

const WRITE_LOCK = "onden-write:";
/** One entry per key this page is sending, shared by every save of that key now on its way here. Two saves of one key
 *  can overlap (the day's note created from two places at once, a focus session resending its attempt): each takes a
 *  share and lets go of its own, and the lock goes when the last share does. A second lock per save would wait for
 *  the first save's release, which comes only after the lane reaches that save; a later save already in the lane would
 *  wait on it for good. */
const sendingHere = new Map<string, Sending>();
/** `release` is there once the lock is held, so a page on its way out can let go without waiting a turn; `calledOff`
 *  withdraws the request while it still waits. */
type Sending = { held: Promise<() => void>; shares: number; release: (() => void) | null; calledOff: AbortController };
/** Set by stopAllSendingHere: this page sends nothing more, so it takes no write lock again. */
let sendsNoMore = false;

/** Resolves once the write's lock is held, so no other tab can take its row from the moment the row exists.
 *  Every call takes one share, given back by one stopSendingHere. */
export function startSendingHere(idemKey: string): Promise<void> {
  if (sendsNoMore) return Promise.resolve();
  const entry = sendingHere.get(idemKey);
  if (entry) { entry.shares += 1; return entry.held.then(() => {}); }
  const calledOff = new AbortController();
  const held = holdLockUntilReleased(WRITE_LOCK + idemKey, calledOff.signal);
  const sending: Sending = { held, shares: 1, release: null, calledOff };
  // Granted only after the page let go of everything (the request already on its way): let go of this one too.
  void held.then((release) => { if (sendsNoMore) release(); else sending.release = release; });
  sendingHere.set(idemKey, sending);
  return held.then(() => {});
}

/** This page will send nothing more, though it is not closed: it goes into the back/forward cache (pageLeave.ts), where
 *  the page is frozen with what it held (lib/pageHide.ts onPageCached). Every write it was sending is let go at once —
 *  its row stays in the queue, and the next page's drain sends it under its key — and saves after this (those of the
 *  same pagehide) take no lock. The send lane's goes with them (webLock.ts endTabLocks). A frozen page holding one would
 *  keep the next page's drain waiting on it (whenSentElsewhere), or get it thrown out of the cache. */
export function stopAllSendingHere(): void {
  sendsNoMore = true;
  endTabLocks();
  endTypingMarks();
  for (const sending of sendingHere.values()) {
    if (sending.release) sending.release();
    else sending.calledOff.abort();
  }
  sendingHere.clear();
}

export function stopSendingHere(idemKey: string): void {
  const entry = sendingHere.get(idemKey);
  if (!entry || --entry.shares > 0) return;
  sendingHere.delete(idemKey);
  void entry.held.then((release) => release());
}

export function isSendingHere(idemKey: string | null): boolean { return idemKey !== null && sendingHere.has(idemKey); }

/** Keys of queued writes another live tab is sending itself (their lock is held, and not by this page). */
export async function sendingElsewhere(): Promise<Set<string>> {
  const names = await heldLockNames(WRITE_LOCK);
  return new Set([...names].map((name) => name.slice(WRITE_LOCK.length)).filter((key) => !sendingHere.has(key)));
}

/** Resolves when no other tab holds this write's lock any more. */
export function whenSentElsewhere(idemKey: string): Promise<void> { return whenLockFree(WRITE_LOCK + idemKey); }
