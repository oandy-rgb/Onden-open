// "A newer version is out": the server says which build it runs on every API
// response (X-Onden-Build, backend buildHeader.ts); a page built from another
// revision offers a reload instead of running old code against a new API for
// days. The reload is the stale-chunk one (lazyWithReload): the open draft is
// saved first.
//
// One rule: the workspace only offers the reload (the 「有新版，重新載入」 notice), whatever says the page is old — the
// server runs another build (every deploy gives the backend the frontend's build id, scripts/deploy-vps.sh), the
// protocol gate says "page_old", or a write was refused as too old (426). Text typed into a box that is not a note
// draft (「記一下」, the AI chat, a rename) lives only in its component, where no draft or queue check can see it, so a
// reload the person did not ask for could lose it. Only the loading screens reload by themselves
// (components/BootWatchdog: nothing can be typed there yet). The next opening gets the new page anyway: navigations
// are not served from the cache (public/sw.js), and that page also becomes the offline shell.

import { useState } from "react";
import { useT } from "./i18n";
import { setClientTooOldListener, setServerBuildListener } from "./api";
import { SESSION_KEYS, writeSession } from "./sessionPrefs";
import { setNewVersionAvailable } from "./newVersion";
import { BUILD_ID, reloadForNewVersion, isNewerServerBuild, type ReloadVerdict } from "./lazyWithReload";

let latestServerBuild: string | null = null;

/** Start listening to the server's build (idempotent). */
export function watchServerBuild(): void {
  setServerBuildListener(noteServerBuild);
  setClientTooOldListener(noteClientTooOld);
}

/** The protocol gate says "page_old" (lib/api.ts calls this on every answer while it does), or the server refused a
 *  write as too old (426): whatever the build ids say, this page is old.
 *  What the person typed stays (the write is a refusal that keeps its input, lib/data/writeErrors). */
export function noteClientTooOld(): void {
  offerReload(true);
}

/** The one place a page that is older than the server is handled in the workspace: the 「有新版，重新載入」 notice
 *  only, never a reload by itself (see the top). */
function offerReload(newer: boolean): void {
  if (newer) setNewVersionAvailable(true);
}

/** The build the server (or, in the trial version, the published folder's build file) says is current. */
export function noteServerBuild(serverBuild: string | null): void {
  if (serverBuild) latestServerBuild = serverBuild;
  offerReload(isNewerServerBuild(serverBuild, BUILD_ID));
}

/** The reload button of a screen with no toast to explain a refusal (components/BootWatchdog, components/MembershipGate):
 *  reloadForNewBuild, plus the sentence to show when the last press could not reload (null otherwise). */
export function useReloadForNewBuild(): [refusal: string | null, reload: () => void] {
  const t = useT();
  const [refused, setRefused] = useState(false);
  return [refused ? t("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.") : null, () => {
    setRefused(false);
    void reloadForNewBuild().then(verdict => setRefused(verdict.kind !== "safe"), () => setRefused(true));
  }];
}

/** 「有新版，重新載入」: reload once no text lives only in memory. Anything but
 *  `safe`: the page stays, and the verdict says why. */
export async function reloadForNewBuild(): Promise<ReloadVerdict> {
  if (latestServerBuild) writeSession(SESSION_KEYS.buildNotice, latestServerBuild); // unwritten: at worst we ask again
  return reloadForNewVersion();
}
