// The browser app's program kept on this device, so it opens with no network: the page's one door to it. The files and the
// rule that keeps builds apart are the Service Worker's (browser-sw/kept-program.js; docs/architecture/browser-app.md §23).
//
//   keepProgram()                  once the app is usable: fetch what is missing, in the background; safe to call offline
//   useKeptProgram()               what may be said about it: `copy` is "ready" only when every file is here
//   switchToDownloadedProgram()    at a page's start, before anything is typed: move on to a newer build that is waiting
//   fetchNewerProgram()            a newer build was published: get it all first, then it may be offered
//   downloadProgramNow()           the person asked although the connection saves data
//   makeRoomForNotes()             a save found no room left: the program copy goes, so the notes get its space (never the other way round)
//   takeNewerWithoutKeeping()      the newer build could not be kept: give up the kept one and load the newer from the host

import { useSyncExternalStore } from "react";
import type { BridgeSaveState } from "@onden/markdown";
import { reloadPage } from "./api";
import { onAppResume } from "./appResume";
import { isBrowserOnline, prefersSavedData } from "./browserNetwork";
import { documentBaseUrl } from "./documentAccess";
import { registerModuleState } from "./moduleState";
import { BUILD_ID } from "./lazyWithReload";
import { setNewVersionAvailable } from "./newVersion";
import { programController } from "./browserAppMedia";
import { serviceWorkerContainer } from "./storagePersist";

export type KeptProgram = {
  /** "released": it was here and was removed because a save found no room. */
  copy: "none" | "getting" | "ready" | "no-space" | "released" | "saving-data" | "unsupported";
  /** While "getting": files here / files of the build. */
  progress?: { done: number; total: number };
  /** A newer build that is not in use yet: not downloaded (saving data), not all kept (cut, or no room), or kept but
   *  another tab has the old one open. */
  newer?: "held-back" | "not-kept" | "other-tabs";
  /** The last 「use the newer version now」 found the host not serving a whole page: the kept build stayed. */
  hostUnreachable?: boolean;
};

type Answer = { state: string; done?: number; total?: number; build?: string };

let now: KeptProgram = { copy: "none" };
const listeners = new Set<() => void>();
const set = (next: KeptProgram) => { now = next; listeners.forEach((listener) => listener()); };

export function useKeptProgram(): KeptProgram {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => now);
}

/** A "keep" message answers within its batch (10 s) plus the slowest file under way; silence past this is a lost worker. */
const ANSWER_MS = 120_000;
const RETRY_MS = [30_000, 120_000, 600_000];
/** After the workspace is in (and the page is then idle): started any earlier, the download competed with drawing the first
 *  screen (a first visit on a slowed phone window took about 1.5 s longer, 2026-12-24). */
const SETTLE_MS = 5_000;
const INSTALL_WAIT_MS = 10 * 60_000;
const TAKE_OVER_MS = 5_000;
/** The browser changes workers only once the old one is done: after a take-over that can be 30 s of it being idle. */
const CHANGE_MS = 90_000;
/** A start waits no longer than this to hear which build serves it (a worker of an older kind never answers). */
const WHICH_BUILD_MS = 1_500;

function ask(worker: ServiceWorker, question: "status" | "keep" | "allow-download" | "release" | "take-over" | "host-serves-page", ms = ANSWER_MS): Promise<Answer | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), ms);
    channel.port1.onmessage = (message: MessageEvent<Answer>) => { clearTimeout(timer); resolve(message.data); };
    worker.postMessage({ type: "onden-program", ask: question, build: BUILD_ID }, [channel.port2]);
  });
}

const registration = () => serviceWorkerContainer()?.getRegistration(new URL("./", documentBaseUrl()).href);

let running = false;
let released = false;
let failures = 0;
let retry: ReturnType<typeof setTimeout> | undefined;

/** Say at once when it is all here already: with no network too. */
async function look(): Promise<void> {
  const worker = programController();
  if (worker && (await ask(worker, "status", 5_000))?.state === "ready") set({ ...now, copy: "ready", progress: undefined });
}

async function fill(): Promise<void> {
  const worker = programController();
  if (!worker || running || released) return;
  running = true;
  clearTimeout(retry);
  try {
    await look();
    if (now.copy === "ready") return;
    while (isBrowserOnline() && !released) {
      const answer = await ask(worker, "keep");
      if (answer?.state === "getting") {
        set({ ...now, copy: "getting", progress: { done: answer.done ?? 0, total: answer.total ?? 0 } });
        continue;
      }
      if (answer?.state === "ready" || answer?.state === "no-space" || answer?.state === "saving-data") {
        failures = 0;
        set({ ...now, copy: answer.state, progress: undefined });
      } else if (!released) {
        // A cut download, a host in the middle of a new deploy: what arrived is kept, the rest is asked for later.
        set({ ...now, copy: "none", progress: undefined });
        retry = setTimeout(() => void fill(), RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
      }
      return;
    }
    if (now.copy === "getting") set({ ...now, copy: "none", progress: undefined });
  } finally {
    running = false;
  }
}

/** `then` once the workspace has loaded; returns how to stop waiting. The store is asked for on use: the shell that calls
 *  this draws before the app's code is here. */
function whenNotesShown(then: () => void): () => void {
  let stop = () => {};
  let stopped = false;
  void import("./appStore").then(({ getAppState, subscribeApp }) => {
    if (stopped) return;
    if (getAppState().bootstrapped) { then(); return; }
    stop = subscribeApp(() => {
      if (!getAppState().bootstrapped) return;
      stop();
      then();
    });
  }, () => {});
  return () => { stopped = true; stop(); };
}

function whenIdle(run: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, options: { timeout: number }) => void }).requestIdleCallback;
  if (idle) idle(run, { timeout: SETTLE_MS });
  else run();
}

/** Fetch it now: keepProgram waits for the notes to be on screen first, and a page that shows none (browserApp/KeepingCopy.tsx) would wait for ever. */
export function keepProgramNow(): void {
  void fill();
}

/** Keep the program on this device, from now until the page closes. Returns how to stop. */
export function keepProgram(): () => void {
  const container = serviceWorkerContainer();
  if (!container) { set({ copy: "unsupported" }); return () => {}; }
  const again = () => void fill();
  void look();
  let first: ReturnType<typeof setTimeout> | undefined;
  const stopWaiting = whenNotesShown(() => { first = setTimeout(() => whenIdle(again), SETTLE_MS); });
  container.addEventListener("controllerchange", again);
  const stopResume = onAppResume(again, ["online"]);
  return () => {
    stopWaiting();
    clearTimeout(first);
    clearTimeout(retry);
    container.removeEventListener("controllerchange", again);
    stopResume();
  };
}

/** Another tab's page may have let a newer worker take over after this page was loaded: it cannot serve this build's
 *  files, so this page starts over on the newer one. */
async function startedOnAnotherBuild(controller: ServiceWorker): Promise<boolean> {
  const serving = await ask(controller, "status", WHICH_BUILD_MS);
  if (serving?.state !== "ready" || serving.build === undefined || serving.build === BUILD_ID) return false;
  reloadPage();
  return true;
}

/** Resolves true when the page is reloading onto the newer build (nothing more to start). `waitedForAnotherTab`: this
 *  page got its turn only now; the page that had it may still be loading again, and a take-over asked in that moment can
 *  leave the browser stuck between workers. It starts on the build it was loaded with, whose worker stays. */
export async function switchToDownloadedProgram(waitedForAnotherTab: boolean): Promise<boolean> {
  const container = serviceWorkerContainer();
  const controller = programController();
  if (!container || !controller) return false;
  const waiting = (await registration())?.waiting;
  // Nothing is asked of the old worker before a take-over: a question starts its idle wait over (CHANGE_MS).
  if (!waiting) return startedOnAnotherBuild(controller);
  if (waitedForAnotherTab) {
    set({ ...now, newer: "other-tabs" });
    return startedOnAnotherBuild(controller);
  }
  const changed = new Promise<boolean>((resolve) => {
    container.addEventListener("controllerchange", () => resolve(true), { once: true });
    setTimeout(() => resolve(false), CHANGE_MS);
  });
  const answer = await ask(waiting, "take-over", TAKE_OVER_MS);
  if (answer?.state === "other-pages") {
    set({ ...now, newer: "other-tabs" });
    return startedOnAnotherBuild(controller);
  }
  // Asked and not refused: no app of this build is started while the change may still come. When it does not come in
  // time, the browser is keeping the old worker: this build starts, and nothing navigates.
  if (!(await changed)) return false;
  reloadPage();
  return true;
}

/** Whether the newer build the host now publishes may be offered for a reload. With no kept program a reload gets it
 *  from the host; with one, a reload would reopen the kept build until the newer one is all here. One wait at a time. */
export function fetchNewerProgram(): Promise<boolean> {
  fetching ??= newerProgram().finally(() => { fetching = null; });
  return fetching;
}

let fetching: Promise<boolean> | null = null;

async function newerProgram(): Promise<boolean> {
  const controller = programController();
  const found = await registration();
  if (!controller || !found || (await ask(controller, "status", 5_000))?.state !== "ready") return true;
  // Caught as it appears: one that fails to install at once is gone again before update() answers.
  let appeared: ServiceWorker | null = null;
  const note = () => { appeared = found.installing; };
  found.addEventListener("updatefound", note);
  await found.update().catch(() => {});
  found.removeEventListener("updatefound", note);
  const next = (appeared as ServiceWorker | null) ?? found.installing ?? found.waiting;
  // The host still serves the old worker (a cache between): nothing to say until it does not.
  if (!next) return false;
  const installed = await new Promise<boolean>((resolve) => {
    const look = () => {
      if (next.state === "installed" || next.state === "activating" || next.state === "activated") resolve(true);
      else if (next.state === "redundant") resolve(false);
    };
    next.addEventListener("statechange", look);
    setTimeout(() => resolve(false), INSTALL_WAIT_MS);
    look();
  });
  if (!installed) set({ ...now, newer: prefersSavedData() ? "held-back" : "not-kept" });
  return installed;
}

/** The person's consent to download on a connection that saves data: the first copy, or a newer build. A newer build
 *  once here is only offered (the 「有新版，重新載入」 notice), never loaded by itself: text may be being typed by then
 *  (lib/buildVersion.ts). */
export async function downloadProgramNow(): Promise<void> {
  const controller = programController();
  if (!controller) return;
  await ask(controller, "allow-download", 5_000);
  if (now.newer === "held-back") {
    set({ ...now, newer: undefined });
    if (await fetchNewerProgram()) setNewVersionAvailable(true);
    return;
  }
  await fill();
}

/** Give back the space of the kept program, and keep no more of it from this page (lib/deviceMode.ts: this device stops being its own copy). */
export async function releaseProgram(): Promise<void> {
  const controller = programController();
  if (!controller) return;
  released = true;
  clearTimeout(retry);
  await ask(controller, "release", 10_000);
}

/** Only for a save the browser refused for lack of room: damage or any other failure leaves the program, which is what
 *  opens the notes with no network. `saveAgain` runs once the room is there. */
export async function makeRoomForNotes(save: BridgeSaveState, saveAgain: () => unknown): Promise<void> {
  const controller = programController();
  if (!save.full || save.damage || released || !controller) return;
  released = true;
  clearTimeout(retry);
  await ask(controller, "release", 10_000);
  set({ copy: "released" });
  await saveAgain();
}

/** A person is never held on an old build: with no kept copy the next load is the host's. The kept copy goes only once
 *  the host serves the newer page whole (index, scripts, styles, and the local backend's worker and engine): this button shows when downloads fail, which is when the
 *  host may be out of reach, and a page with no copy and no host opens nowhere. Otherwise the kept build stays and says so. */
export async function takeNewerWithoutKeeping(): Promise<void> {
  const controller = programController();
  if (!controller || !isBrowserOnline()) return;
  if ((await ask(controller, "host-serves-page", 30_000))?.state !== "serves") {
    set({ ...now, hostUnreachable: true });
    return;
  }
  await ask(controller, "release", 10_000);
  reloadPage();
}

registerModuleState({ name: "keptProgram", scope: "page", clear: () => { clearTimeout(retry); running = false; released = false; failures = 0; fetching = null; set({ copy: "none" }); } });
