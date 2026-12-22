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

type ReloadButton = [refusal: string | null, reload: () => void];

/** A reload button and the sentence to show when the last press could not reload (null otherwise), for a screen with no
 *  toast to explain a refusal. The sentence follows the verdict: no network is not "your text may be unsaved". */
function useReloadButton(reload: () => Promise<ReloadVerdict>): ReloadButton {
  const t = useT();
  const [refused, setRefused] = useState<ReloadVerdict["kind"] | null>(null);
  const refusal = refused === null ? null
    : refused === "offline" ? t("No network right now, so the new version can't load. Reload once you're back online.")
    : t("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.");
  return [refusal, () => {
    setRefused(null);
    void reload().then(verdict => setRefused(verdict.kind === "safe" ? null : verdict.kind), () => setRefused("unknown"));
  }];
}

/** The reload button for a newer build (components/BootWatchdog's new-version card, components/MembershipGate):
 *  reloadForNewBuild, which remembers the server build and, offline, would only reopen the cached old page, so it says so. */
export function useReloadForNewBuild(): ReloadButton {
  return useReloadButton(reloadForNewBuild);
}

/** The reload button of a loading screen that stalled or failed (components/BootWatchdog): the reload itself is the
 *  remedy, so it goes ahead offline too (lazyWithReload's reloadForNewVersion without an argument). */
export function useReloadPage(): ReloadButton {
  return useReloadButton(() => reloadForNewVersion());
}

/** 「有新版，重新載入」: reload once no text lives only in memory. Anything but
 *  `safe`: the page stays, and the verdict says why. */
export async function reloadForNewBuild(): Promise<ReloadVerdict> {
  return reloadForNewVersion({ serverBuild: latestServerBuild ?? undefined });
}
