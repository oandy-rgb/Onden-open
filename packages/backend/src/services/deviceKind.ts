// Which kind of device this backend is. A leaf (config only), so what stores a file can ask without loading the join code;
// peerJoin.ts hands both on to the screens and routes of joining.

import { config } from "../config.js";

/** Whether this backend is the desktop app, whose shell starts the backend with ONDEN_DESKTOP_DATA_DIR (packages/desktop/src/backendProcess.mjs). server.ts
 *  starts the schedule on it; the browser version starts its own (browser/peerNode.ts).
 *    if (isDesktopBackend()) startPeerSchedule(hubScheduleDeps) */
export function isDesktopBackend(): boolean {
  return Boolean(config.str("ONDEN_DESKTOP_DATA_DIR"));
}

/** Which kind of device this backend is, or null on a server (a centre). Asked once, when routes/peer.ts is loaded: the join screen's routes are not mounted on
 *  a server at all, and the ways back that set the whole database aside on disk (peerRejoin.ts) and the duty (dutyNode.ts: the jobs with outside effects need a
 *  server, which the browser version is not) only on the desktop. The browser version is the backend in a page's worker (browser/env.ts sets ONDEN_BROWSER_APP).
 *  The own-node switch is still asked at every request (routes/peer.ts).
 *    deviceKind()   // "desktop" | "browser" | null */
export function deviceKind(): "desktop" | "browser" | null {
  if (isDesktopBackend()) return "desktop";
  return config.is("ONDEN_BROWSER_APP", "1") ? "browser" : null;
}
