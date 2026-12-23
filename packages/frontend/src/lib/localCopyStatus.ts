// Whether this device's offline copy could not be saved (the local database
// worker reports it, see localDbWorker noteSaveFailed). Queued changes are
// still safe in the local journal; what is lost is the cached workspace, and
// it is read from the server again. Tiny external store, like data/syncStatus.

import { useSyncExternalStore } from "react";

let unavailable = false;
const listeners = new Set<() => void>();

export function setLocalCopyUnavailable(next: boolean): void {
  if (unavailable === next) return;
  unavailable = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useLocalCopyUnavailable(): boolean {
  return useSyncExternalStore(subscribe, () => unavailable, () => false);
}

// Text typed in the editor that this device does not hold yet (data/draftJournal.ts tells it): no database has it, so the
// browser app's save state counts it as unsaved (lib/browserAppBridge.ts).
let unkeptTyping = () => false;
export function tellUnkeptTypingBy(source: () => boolean): void { unkeptTyping = source; }
export function hasUnkeptTyping(): boolean { return unkeptTyping(); }
