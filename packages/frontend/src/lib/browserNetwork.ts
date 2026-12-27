// What the browser says about the network. Kept apart from lib/data/connectivity (which pulls in the sync engine)
// and outside lib/data so a light module (lazyWithReload, on the boot path) can ask without loading the data layer;
// the sync engine, the write queue and note search ask here too.

import type { InstallEnv } from "./browserAppInstall";
import { hasAnyCoarsePointer, runsStandalone } from "./mediaQuery";
import { hostCan } from "./hostCapabilities";
/** The browser's own network state: false only when it says offline. True where it cannot be asked
 *  (no `navigator`), so a missing answer never blocks a request. */
export function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** A protocol hold stops sends but does not prove a network failure. A real disconnect
 * wins over that hold. Static files use only the browser signal, never the API queue. */
export function connectionForRead(source?: { online: boolean; heldForUpdate: boolean }): "online" | "update" | "offline" {
  // With no source the question is about the app's own files, which are the network's (or the kept program's) wherever
  // the backend is.
  if (!isBrowserOnline() && !(source && hostCan("backendHere"))) return "offline";
  if (!source || source.online) return "online";
  return source.heldForUpdate ? "update" : "offline";
}

/** Whether this page's backend can be asked now, as far as the page can tell without asking: always where that backend
 *  is in this browser (lib/hostCapabilities.ts "backendHere": it answers with no network), elsewhere the browser's own
 *  network state. The one judgment for "is it worth sending a request to /api now"; fetching the app's own files (a
 *  lazily loaded screen) is still the network's, isBrowserOnline. */
export function backendReachable(): boolean {
  return hostCan("backendHere") || isBrowserOnline();
}

/** The browser's Data Saver switch (Network Information API; absent in most desktop browsers). */
export function prefersSavedData(): boolean {
  if (typeof navigator === "undefined") return false;
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/** The kind of connection the browser says it is on ("wifi", "cellular", …); undefined where it does not say (most desktop
 *  browsers, and every browser on an iPhone). */
export function connectionType(): string | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { connection?: { type?: string } }).connection?.type;
}

/** Run `run` when the browser says the network changed: online or offline, and another kind of connection or Data Saver
 *  where it says those (Chromium; not an iPhone). Returns the undo. */
export function onConnectionChange(run: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const connection = (navigator as Navigator & { connection?: Partial<EventTarget> }).connection;
  const sources: [Partial<EventTarget> | undefined, string][] = [[window, "online"], [window, "offline"], [connection, "change"]];
  for (const [source, type] of sources) source?.addEventListener?.(type, run);
  return () => { for (const [source, type] of sources) source?.removeEventListener?.(type, run); };
}

/** The browser's name and major version ("Chrome 130"), for a report the person copies; never the full identification string. */
export function browserSummary(): string {
  if (typeof navigator === "undefined") return "unknown";
  const ua = navigator.userAgent;
  const pick = (name: string, pattern: RegExp) => { const m = pattern.exec(ua); return m ? `${name} ${m[1]}` : null; };
  const family = pick("Edge", /Edg\/(\d+)/) ?? pick("Firefox", /Firefox\/(\d+)/) ?? pick("Chrome", /(?:Chrome|CriOS)\/(\d+)/) ?? pick("Safari", /Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari/) ?? "unknown";
  const system = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "unknown system";
  return `${family} on ${system}`;
}

/** What lib/browserAppInstall.ts needs to know about this browser to decide whether to urge "add to the Home Screen". */
export function homeScreenEnv(): InstallEnv {
  if (typeof navigator === "undefined") return { userAgent: "", platform: "", hasTouch: false, standalone: false };
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || runsStandalone();
  return { userAgent: navigator.userAgent, platform: navigator.platform, hasTouch: hasAnyCoarsePointer(), standalone };
}
