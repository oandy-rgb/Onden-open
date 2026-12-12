// When a build keeps the notes only on this device (the browser trial, src/browserApp): what the save line
// says instead of 「已連線」 and what pressing it opens. The shell that owns that storage sets it; SyncStatus,
// useSyncTrouble and the account status read it, so they never import trial code. Tiny external store, like
// localCopyStatus.

import { useSyncExternalStore } from "react";
import { t } from "./i18n";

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

/** This page keeps the notes only on this device for its whole life. Unlike the status line (set once the shell's
 *  notice has loaded), this is declared before the app mounts, so the sync engine's first pass already knows it;
 *  lib/hostCapabilities.ts reads it. Never undone: another kind of page is another page load. */
let localOnlyHost = false;

/** The shell that owns the on-device storage (browserApp/BrowserAppShell.tsx), before it mounts the app.
 *  `false` only for tests going back to a page with a server. */
export function declareLocalOnlyHost(localOnly = true): void {
  localOnlyHost = localOnly;
}

export function isLocalOnlyHost(): boolean {
  return localOnlyHost;
}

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

/** What a local-only page says before its shell has reported (the shell's notice loads lazily, after the app is up): the
 *  page already knows it has no server (`declareLocalOnlyHost`), so no screen may read this gap as "a server, not answering". */
const BEFORE_STATUS = (): LocalOnlyStatus => ({ label: t("Starting…"), trouble: null, open: () => {} });
let beforeStatus: LocalOnlyStatus | null = null;

export function useLocalOnlyStatus(): LocalOnlyStatus | null {
  const reported = useSyncExternalStore(subscribe, () => status, () => null);
  if (reported || !localOnlyHost) return reported;
  return (beforeStatus ??= BEFORE_STATUS());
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
