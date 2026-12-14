// @ts-nocheck
// Snapshot of src/lib/localOnlyStatus.ts as released (npm run capture:client-writes); not type-checked here.
// When the notes are kept by the backend on this device (the browser version, src/browserApp: the trial, or one of the
// owner's devices joined to their server): what the save line says instead of 「已連線」 and what pressing it opens.
// The shell that owns that storage sets it; SyncStatus, useSyncTrouble and the account status read it, so they never
// import browser-version code. Tiny external store, like localCopyStatus. Which kind of page this is: lib/hostCapabilities.ts.

import { useSyncExternalStore } from "react";

export type LocalOnlyStatus = {
  /** The calm line: where the notes are and that they are saved. */
  label: string;
  /** Something the person should act on (not saved, no storage, a backup due), or null. */
  trouble: string | null;
  open: () => void;
  /** Open the screen that takes a file from another device into this one (browserApp/BringEntry); only the trial version has it. */
  bringNotes?: () => void;
  /** This copy has one local person and no password (the browser version): confirming a file of all the notes is a timed press, not a password. */
  signsInWithoutPassword?: boolean;
};

let status: LocalOnlyStatus | null = null;
const listeners = new Set<() => void>();

export function setLocalOnlyStatus(next: LocalOnlyStatus | null): void {
  status = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useLocalOnlyStatus(): LocalOnlyStatus | null {
  return useSyncExternalStore(subscribe, () => status, () => null);
}

/** The backend in this browser is still opening while the app already shows the page's own copy (browserApp/BrowserAppShell.tsx):
 *  nothing may be edited until it answers (lib/capabilities.ts), so nothing typed can be lost if the page closes or the start fails. */
let opening = false;

/** The shell, before it mounts the app early (true) and once the backend is ready (false). */
export function setLocalHostOpening(next: boolean): void {
  opening = next;
  for (const listener of listeners) listener();
}

export function isLocalHostOpening(): boolean { return opening; }

export function useLocalHostOpening(): boolean {
  return useSyncExternalStore(subscribe, () => opening, () => false);
}
