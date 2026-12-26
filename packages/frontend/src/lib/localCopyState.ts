import { registerModuleState } from "./moduleState";
import { hostCan } from "./hostCapabilities";
// Is there a local (offline) copy on this device right now? Kept apart from
// localDb.ts, which owns the worker: the state is read by the sync engine and
// the notices, and changes when the worker is replaced or cannot be opened.
//
// "ok"         the worker answers.
// "restarting" it died or hung (or errored): it was terminated, and the next
//              call starts a new one, which replays the snapshot and journal.
// "none"       the copy could not be opened at all (IndexedDB blocked, snapshot
//              unreadable): this page runs from server data only, and says so.
// "unresponsive" the worker did not answer while opening the copy, twice
//              (lib/localDb openLocalCopy). Not "none": the copy on disk (snapshot
//              and journal, with any queued writes) is still there and untouched.
//              Until it opens, the page runs as "none" does (server data, writes
//              sent directly, nothing kept — except while the queue on disk holds a write: a newer one then waits
//              for the person in recovery, lib/data/writeQueue); reopenStalledLocalCopy tries again with
//              a fresh worker, and the notice offers a reload.
// "keptByNode" this page keeps no copy, and needs none: the backend on this device keeps the notes (lib/hostCapabilities.ts
//              "localNode", the page asks it through /api). Fixed for the page: the worker is never started, so sql.js is never
//              loaded; every call is refused at once, as in "none", and nothing is said (the copy is not missing, it is the node's).
export type LocalCopyState = "ok" | "restarting" | "unresponsive" | "none" | "keptByNode";

/** No usable copy right now: calls are refused at once and the page runs from what /api answers ("none", "unresponsive",
 *  "keptByNode"). */
export function runsWithoutLocalCopy(state: LocalCopyState = getLocalCopyState()): boolean {
  return state === "none" || state === "unresponsive" || state === "keptByNode";
}

let state: LocalCopyState = "ok";
const listeners = new Set<(next: LocalCopyState) => void>();

// The page's kind is declared before the app mounts and never changes (lib/hostCapabilities.ts), so this answer does not either:
// nothing has to set it, and no failure or retry of the worker can move it.
export function getLocalCopyState(): LocalCopyState { return hostCan("deviceSync") ? "keptByNode" : state; }

export function subscribeLocalCopy(listener: (next: LocalCopyState) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setLocalCopy(next: LocalCopyState): void {
  if (hostCan("deviceSync") || state === next) return;
  state = next;
  for (const listener of [...listeners]) listener(next);
}

/** Tests: back to "ok", no listeners. */
export function _resetLocalCopyForTests(): void {
  state = "ok";
  listeners.clear();
}
registerModuleState({ name: "localCopyState", scope: "page", clear: _resetLocalCopyForTests });
