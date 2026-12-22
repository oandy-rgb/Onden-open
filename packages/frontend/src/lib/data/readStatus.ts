import { useEffect, useState } from "react";
import type { TargetedWrite } from "../pendingWriteTargets";

/** How far a value read from `lib/data` can be trusted right now. It is worked out from facts each time, never
 *  stored: a stored copy would be a second answer that can disagree with the queue it came from. */
export type ReadStatus =
  | "loading"  // the first read has not come back: the value is empty, which does not mean there is nothing
  | "current"  // no unconfirmed write points at it, even if the network is down
  | "pending"  // a write that points at it is not confirmed yet (in the write queue; on one of the owner's devices, not sent to the server)
  | "offline"  // the same, and it cannot be sent now (the connection is down; a new deployment is not "offline")
  | "unreadable" // the device's own copy could not be read, so the value is empty without meaning anything (a retry reads it again)
  | "failed";  // the server refused a write that points at it; the input is kept for the person, nothing rolls back

/** A value and how far to trust it. `value` may include changes this device made that the server has not confirmed yet
 *  (a task just added shows in the list at once); `status` says so while one is unconfirmed, and `failed` when the server
 *  refused it. A reader never treats `value` as confirmed without checking `status`. */
export type Read<T> = {
  value: T;
  status: ReadStatus;
  /** When the oldest unconfirmed write that points at the value was recorded (ms since epoch); null with none. */
  unconfirmedSince: number | null;
};

/** What a status is worked out from. `waiting` are writes not yet confirmed (queued, or on their way from this page);
 *  `refused` are writes the server refused, held for the person. `affects` says whether a write changes the value
 *  being read (judged by its targets, lib/pendingWriteTargets, never by parsing its path). */
type ReadFacts = {
  loaded: boolean;
  /** The first read failed for good (appStore cachedRelationsUnreadable): an error to show, with a retry, instead of "loading". */
  unreadable?: boolean;
  /** Reachability from useWaitingFacts, not permission to send: a version hold is still pending. */
  online: boolean;
  waiting: readonly TargetedWrite[];
  refused: readonly TargetedWrite[];
  affects: (write: TargetedWrite) => boolean;
  /** Something not confirmed whose targets are not known (one of the owner's devices: changes kept here and not sent to the server yet,
   *  waitingFacts.ts): it may touch any value, so no value is `current` while it holds. */
  waitingEverywhere?: boolean;
  deviceRemoved?: boolean;
};

/** The single place a read's status is decided. A refusal outranks waiting (it needs the person); waiting is
 *  "offline" when the connection is down, else "pending". Where the facts come from (the write queue, or on one of the
 *  owner's devices also the changes not sent to the server) is waitingFacts.ts's business, not the screen's. */
export function readStatusOf(facts: ReadFacts): ReadStatus {
  if (facts.unreadable) return "unreadable";
  if (!facts.loaded) return "loading";
  if ((facts.waitingEverywhere && facts.deviceRemoved) || facts.refused.some(facts.affects)) return "failed";
  if (facts.waitingEverywhere || facts.waiting.some(facts.affects)) return facts.online ? "pending" : "offline";
  return "current";
}

/** How long a save may stay unconfirmed before the screen says so. A normal save is confirmed well within this and
 *  should not interrupt anyone; a slow or stuck one is worth a line. */
export const SLOW_UNCONFIRMED_MS = 2000;

/** The status a screen should show: `pending` is held back until the oldest unconfirmed write has waited
 *  `SLOW_UNCONFIRMED_MS` (shown as `current` until then); `offline`, `failed` and the rest show at once. The status itself
 *  stays the plain fact from `readStatusOf`; only what is shown waits. */
export function useShownStatus({ status, unconfirmedSince }: Pick<Read<unknown>, "status" | "unconfirmedSince">): ReadStatus {
  const [slowSince, setSlowSince] = useState<number | null>(null);
  const waiting = status === "pending" ? unconfirmedSince : null;
  useEffect(() => {
    if (waiting === null) { setSlowSince(null); return; }
    const left = waiting + SLOW_UNCONFIRMED_MS - Date.now();
    if (left <= 0) { setSlowSince(waiting); return; }
    const timer = setTimeout(() => setSlowSince(waiting), left);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (status !== "pending") return status;
  return slowSince !== null && slowSince === waiting ? "pending" : "current";
}
