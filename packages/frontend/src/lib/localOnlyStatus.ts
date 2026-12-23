// When the notes are kept by the backend on this device (the browser version, src/browserApp: the trial, or one of the
// owner's devices joined to their server): what the save line says instead of 「已連線」 and what pressing it opens.
// The shell that owns that storage sets it; SyncStatus, useSyncTrouble and the account status read it, so they never
// import browser-version code. Tiny external store, like localCopyStatus. Which kind of page this is: lib/hostCapabilities.ts.

import { useSyncExternalStore } from "react";
import { getLocale, t } from "./i18n";
import { hostKind } from "./hostCapabilities";
import { localPlaceWords, type LocalPlace } from "@onden/markdown/contract";
import { localPlatform } from "./storagePersist";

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

/** Where the notes of this page live: the installed Android app (its native bridge is injected before the page loads) or a
 *  web page. The one answer every sentence that says "where are my notes" reads; it needs no declaring because it is a
 *  fact of the page, not a choice of the shell, so even the screens before the app mounts agree. */
export function localPlace(): LocalPlace {
  return localPlatform() === "web" ? "browser" : "app";
}

/** "this browser" / "this app on this device" in the app's language, for filling `{place}` in a sentence. */
export function thisPlace(): string {
  return localPlaceWords(localPlace(), getLocale() === "zh-TW");
}

/** Same words for the screens that run before the dictionary is loaded and keep their own two languages. */
export function thisPlaceFor(zh: boolean): string {
  return localPlaceWords(localPlace(), zh);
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
 *  page already knows its backend is on this device (`declareHost`, lib/hostCapabilities.ts), so no screen may read this gap as "a server, not answering". */
const BEFORE_STATUS = (): LocalOnlyStatus => ({ label: t("Starting…"), trouble: null, open: () => {} });
let beforeStatus: LocalOnlyStatus | null = null;

export function useLocalOnlyStatus(): LocalOnlyStatus | null {
  const reported = useSyncExternalStore(subscribe, () => status, () => null);
  if (reported || hostKind() === "server") return reported;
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
