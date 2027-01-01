// Stale code-split chunks after a deploy, handled in one place.
//
// The app loads features through `lazy(() => import(...))` (hashed files under
// /_astro/). A tab opened before a deploy keeps running the old JS; the new
// frontend no longer serves the old hashed files, so the next lazy feature's
// import fails ("Failed to fetch dynamically imported module", a 404 HTML
// page in place of JS) and the error screen shows until the person reloads.
//
// Here a chunk-load failure does ONE full reload, after the open draft is flushed, so the page picks up the new index
// and its new chunk names. In a workspace that has been shown it takes the server showing that the file is gone
// (probeFile): a request that merely failed on the network, even if the connection is back by the time the handler
// runs, leaves the page alone. While the page is still opening there is nothing to leave alone and only an error
// screen ahead (a lazy part that failed stays failed for the life of the page), so a server that answers is enough:
// see markWorkspaceShown. The guard (sessionStorage) keeps it from looping: at most one automatic reload
// per build of the app, and none within RELOAD_WINDOW_MS of the previous one.
// When the page is not reloading (the file is still served in a shown workspace, the guard says no, the draft could
// not be saved), the file is asked for once more, so one lost request does not leave a screen failed for the life of
// the page; if that fails too, the part is missing. What that looks like is the surrounding screen's choice
// (MissingPartContext, components/MissingPart): inside the workspace only that part says it cannot be opened, or a
// toast does, and it is asked for again when the connection or the person comes back. Where nobody chose (the app
// is still opening, or is not there yet) the import error reaches the error boundary, with its 重新載入 button.
//
// Every code-split component goes through lazyWithReload (raw `lazy(` is
// forbidden elsewhere: src/test/lazyWithReload.test.tsx).

import { pageHref, reloadPage } from "./api";
import { dictionariesReady, t } from "./i18n";
import { onAppResume } from "./appResume";
import { connectionForRead } from "./browserNetwork";
import { isChunkLoadError, pageNeedsUpdate, setNewVersionAvailable } from "./newVersion";
export { isChunkLoadError };
import {
  Component, createContext, createElement, lazy, startTransition, useContext,
  type ComponentType, type ErrorInfo, type LazyExoticComponent, type ReactNode,
} from "react";
import { reportRenderError } from "./reportRenderError";
import type { ReloadGate } from "./data";
import { SESSION_KEYS, readSession, removeSession, sessionAvailable, writeSession } from "./sessionPrefs";

/** This build of the app (astro.config.mjs defines it per build); "dev" in
 *  tests and the native build. */
declare const __ONDEN_BUILD_ID__: string | undefined;
export const BUILD_ID: string = typeof __ONDEN_BUILD_ID__ === "string" ? __ONDEN_BUILD_ID__ : "dev";

export const RELOAD_WINDOW_MS = 30_000;
/** How long a reload waits for the open draft to be saved. */
const FLUSH_TIMEOUT_MS = 3_000;

/** The page reload, behind a seam tests can observe (jsdom can't stub location). */
export const chunkReloadPage = { reload: () => reloadPage() };

/** What the app says about reloading now. `unknown`: it could not tell. `offline`: a reload for a newer build
 *  was asked for while the browser has no network (see `reloadForNewVersion`). */
export type ReloadVerdict = ReloadGate | { kind: "unknown" } | { kind: "offline" };
const SAFE: ReloadVerdict = { kind: "safe", recovered: [] };

type BeforeReload = () => Promise<ReloadVerdict>;
let beforeReload: BeforeReload = async () => SAFE;

/** The app entry registers how to make unsaved work safe before a reload
 *  (flush the open draft, check what lives only in memory). Anything but
 *  `safe` means text would be lost: no reload. */
export function setBeforeChunkReload(fn: BeforeReload): void {
  beforeReload = fn;
}

let workspaceShown = false;

/** The workspace is on screen: from here a file that did not load leaves the page as it is (above). */
export function markWorkspaceShown(): void {
  workspaceShown = true;
}

type Mark = { build: string; at: number };

function readMark(): Mark | null | undefined {
  if (!sessionAvailable()) return undefined; // no guard, so no automatic reload
  try {
    const raw = readSession(SESSION_KEYS.chunkReload);
    if (!raw) return null;
    const mark = JSON.parse(raw) as Partial<Mark>;
    return typeof mark.build === "string" && typeof mark.at === "number" ? { build: mark.build, at: mark.at } : null;
  } catch {
    return null; // an unreadable mark guards nothing, like an absent one
  }
}

/** The browser says it has no network: a file that did not load was never
 *  fetched, not replaced by a deploy (components/AppErrorBoundary says so). */
function browserOffline(): boolean {
  return connectionForRead() === "offline";
}

/** Only describe a deployment when the API or the named file confirmed it. */
export function chunkFailureNotice() {
  if (browserOffline()) return {
    title: t("Not available offline yet"),
    body: t("This part of Onden is not on this device yet. Reconnect, then reload. Your notes are safe."),
  };
  if (pageNeedsUpdate()) return {
    title: t("Onden was updated"),
    body: t("This page is running an older version of Onden. Reload to load the new one. Your notes are safe."),
  };
  return { title: t("Couldn't load this part of Onden"), body: t("Check your connection and try reloading the page.") };
}

/** Whether an automatic reload is allowed now (synchronous: the preload event
 *  must decide on the spot). */
export function canAutoReload(now = Date.now()): boolean {
  // Offline, a failed import is the network, not a deploy, and a reload would
  // leave the app for the browser's offline page: keep the error screen.
  if (browserOffline()) return false;
  const mark = readMark();
  if (mark === undefined) return false;
  if (!mark) return true;
  return mark.build !== BUILD_ID && now - mark.at >= RELOAD_WINDOW_MS;
}

function withTimeout(work: Promise<ReloadVerdict>, ms: number): Promise<ReloadVerdict> {
  // Timing out still reloads: a save that is in flight is kept by the page-exit
  // path (pagehide keepalive flush, unconfirmed-write recovery).
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(SAFE), ms);
    work.then(
      (verdict) => { clearTimeout(timer); resolve(verdict); },
      (cause) => { clearTimeout(timer); console.warn("[reload] blocked: could not check unsaved text", cause); resolve({ kind: "unknown" }); },
    );
  });
}

// The sentence "N notes are in recovery" is for after the reload: the page
// that knows it is gone a moment later.

function rememberReloadNotice(recovered: number): void {
  if (recovered === 0) return;
  writeSession(SESSION_KEYS.reloadNotice, String(recovered)); // unwritten: the recovery panel shows them anyway
}

/** How many notes' unsent text the last reload left in recovery (once). */
export function takeReloadNotice(): number {
  const raw = readSession(SESSION_KEYS.reloadNotice);
  removeSession(SESSION_KEYS.reloadNotice);
  return raw ? Number(raw) || 0 : 0;
}

/** How long the "is the file really gone?" check may take before it counts as a network problem. */
const PROBE_TIMEOUT_MS = 4_000;

const FILE_URL = /https?:\/\/[^\s"')]+|\/[\w./@~-]+\.(?:m?js|css)\b/i;

/** The file a chunk-load error names (Chrome: "...module: <url>", Vite CSS: "...CSS for <path>"). */
function failedFileUrl(failure: unknown): string | null {
  const message = failure && typeof failure === "object" ? (failure as { message?: unknown }).message : null;
  const hit = typeof message === "string" ? FILE_URL.exec(message) : null;
  if (!hit) return null;
  try { return new URL(hit[0], pageHref()).href; } catch { return null; }
}

/** The one place that tells a deploy from a network failure, by asking the server for the file that did not load.
 *  `gone`: the server ANSWERS and no longer has it (404/410, or its HTML page where the file should be). `served`:
 *  it still has it. `silent`: no answer (offline, a blip that is already over when this runs, a timeout) or a server
 *  error. Without a file name in the error (Safari), "the server answers at all" counts as `gone`.
 *  The probe is a HEAD with cache "no-store" on purpose: public/sw.js answers only GET (a cached build file, or the
 *  offline shell page), so a HEAD always reaches the real server and an offline answer can never pass for the
 *  server's (src/test/serviceWorkerCache.test.ts holds the worker to that). */
async function probeFile(failure: unknown): Promise<"gone" | "served" | "silent"> {
  if (typeof fetch !== "function") return "silent";
  const file = failedFileUrl(failure);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(file ?? new URL("/", pageHref()).href, { method: "HEAD", cache: "no-store", signal: controller.signal });
    if (response.status === 404 || response.status === 410) return "gone";
    if (!response.ok) return "silent";
    return !file || /text\/html/i.test(response.headers.get("content-type") ?? "") ? "gone" : "served";
  } catch {
    return "silent";
  } finally {
    clearTimeout(timer);
  }
}

/** Stylesheets that did not load. Vite asks for each one once per page: importing the screen again succeeds without
 *  its stylesheet, whoever asked first (the offline warm-up, lib/offlineWarmup, loses them when the connection drops
 *  halfway). So the page keeps the whole list and links them again itself: once right away, then when the person or the
 *  network comes back and before a screen opens (not after every loss: a warm-up without a connection loses them all). One that stays lost opens its screen without it, rather than not at all. */
const lostStyles = new Set<string>();
/** The stylesheets being asked for again now. */
const restoring = new Map<string, Promise<void>>();
/** How long an opening screen waits for them: the lost one may belong to another screen. */
const STYLE_WAIT_MS = 4_000;

/** The error names one stylesheet, also when several were lost at once; `onStyleError` hears of each. */
function noteLostStyle(failure: unknown): void {
  const file = failedFileUrl(failure);
  if (file?.split("?")[0]?.endsWith(".css")) lostStyles.add(file);
}

function onStyleError(event: Event): void {
  const link = event.target;
  if (!(link instanceof HTMLLinkElement) || link.rel !== "stylesheet" || !link.href || lostStyles.has(link.href)) return;
  lostStyles.add(link.href);
  void restoreStyle(link.href);
}

function restoreStyle(href: string): Promise<void> {
  const asked = restoring.get(href);
  if (asked) return asked;
  const answer = new Promise<void>((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => { lostStyles.delete(href); resolve(); };
    link.onerror = () => { link.remove(); resolve(); };
    document.head.appendChild(link);
  }).finally(() => restoring.delete(href));
  restoring.set(href, answer);
  return answer;
}

async function restoreLostStyles(): Promise<void> {
  if (lostStyles.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise<void>((resolve) => { timer = setTimeout(resolve, STYLE_WAIT_MS); });
  await Promise.race([Promise.all([...lostStyles].map(restoreStyle)), enough]);
  clearTimeout(timer);
}

let reloading: Promise<boolean> | null = null;

/** Reload once for a chunk that did not load. Resolves true when the page is reloading
 *  (callers should then wait, not show an error), false when the guard or an
 *  unsaved draft stopped it. Concurrent failures share one attempt. */
function reloadForStaleChunk(failure: unknown): Promise<boolean> {
  // A reload already started (its once-per-build mark is written, so canAutoReload() is false): a later
  // failure joins it and the page keeps waiting, instead of taking the probe path below to an error screen.
  if (reloading) return reloading;
  // Offline there is nothing to reload from, opening or not.
  if (browserOffline()) return Promise.resolve(false);
  const probe = async () => {
    const file = await probeFile(failure);
    // A blocked draft flush leaves the current page open. Keep the same update notice as an API mismatch.
    if (file === "gone" && failedFileUrl(failure)) setNewVersionAvailable(true);
    return file === "gone" || (file === "served" && !workspaceShown);
  };
  // The guard prevents loops. After a reload we still need evidence before saying the file is gone.
  if (!canAutoReload()) return probe().then(() => false);
  return reloadOnceIf(probe);
}

/** The one automatic reload: the once-per-build guard, then `isDeploy` (the evidence that a newer build is out),
 *  then the draft-saving step. Concurrent callers share one attempt. */
function reloadOnceIf(isDeploy: () => Promise<boolean>): Promise<boolean> {
  if (reloading) return reloading;
  if (!canAutoReload()) return Promise.resolve(false);
  const attempt = (async () => {
    if (!(await isDeploy())) { reloading = null; return false; }
    let verdict: ReloadVerdict;
    try { verdict = await withTimeout(beforeReload(), FLUSH_TIMEOUT_MS); } catch { verdict = { kind: "unknown" }; }
    if (verdict.kind !== "safe" || browserOffline()) { reloading = null; return false; }
    if (!writeSession(SESSION_KEYS.chunkReload, JSON.stringify({ build: BUILD_ID, at: Date.now() }))) {
      reloading = null;
      return false; // without the mark a reload could loop
    }
    rememberReloadNotice(verdict.recovered.length);
    chunkReloadPage.reload();
    return true;
  })();
  reloading = attempt;
  return attempt;
}

/** Reload once, by itself, because this page is too old for the server: only the loading screens
 *  (components/BootWatchdog), where nothing can be typed yet; the workspace only shows the notice (lib/buildVersion).
 *  Same once-per-build guard and draft-saving step as a stale chunk; the server's own answer (its protocol or build)
 *  is already the evidence of a deploy, so there is no file probe. Resolves true when the page is reloading. */
export function reloadOnceForNewVersion(): Promise<boolean> { return reloadOnceIf(async () => true); }

/** Reload now because the person asked: the same draft-saving step as a stale chunk, but no once-per-build
 *  guard, since a click is not a loop. Anything but `safe` means the page stays, and the verdict says why.
 *  `newBuild`: the reload is for a newer build (the 「有新版」 notice). Without network it would only reopen
 *  the cached old page, so it answers `offline` instead, checked again after the save because the network
 *  can drop during it; `serverBuild`, when known, is remembered only once the reload really happens.
 *  Without `newBuild` (the boot watchdog, the offline copy that stopped answering) the reload itself is the
 *  remedy and goes ahead offline too. */
export async function reloadForNewVersion(newBuild?: { serverBuild?: string }): Promise<ReloadVerdict> {
  const offline = () => newBuild !== undefined && browserOffline();
  if (offline()) return { kind: "offline" };
  let verdict: ReloadVerdict;
  try { verdict = await withTimeout(beforeReload(), FLUSH_TIMEOUT_MS); } catch { verdict = { kind: "unknown" }; }
  if (verdict.kind !== "safe") return verdict;
  if (offline()) return { kind: "offline" };
  if (newBuild?.serverBuild) writeSession(SESSION_KEYS.buildNotice, newBuild.serverBuild);
  rememberReloadNotice(verdict.recovered.length);
  chunkReloadPage.reload();
  return verdict;
}

/** The server build the person already reloaded for with a button (the workspace notice, the boot watchdog). Normally
 *  the reload ends the difference (every deploy gives the backend the frontend's build id); when it does not (the two
 *  sides were given different ids), asking again for the same server build would only nag. */
function reloadedFor(): string | null {
  return readSession(SESSION_KEYS.buildNotice);
}

/** Whether a server on `serverBuild` means this page (built as `ownBuild`) is
 *  old. Unknown on either side ("dev" in tests and local builds, no header
 *  from a server that does not know) never does. */
export function isNewerServerBuild(serverBuild: string | null, ownBuild: string = BUILD_ID, alreadyReloaded: string | null = reloadedFor()): boolean {
  if (!serverBuild || ownBuild === "dev") return false;
  return serverBuild !== ownBuild && serverBuild !== alreadyReloaded;
}

const NEVER = new Promise<never>(() => {});

type LazyFactory = () => Promise<unknown>;
// Every screen defined below, until the offline warm-up takes them (lib/offlineWarmup):
// it fetches each once while idle, so the first opening after an update does not wait
// for the download and the screen opens without a connection.
const unwarmed = new Set<LazyFactory>();

/** The screens defined since the last call. A screen's file may define more when it loads
 *  (a dialog inside a page), so the warm-up asks again until none are left. */
export function takeUnwarmedScreens(): LazyFactory[] {
  const taken = [...unwarmed];
  unwarmed.clear();
  return taken;
}

/** What is drawn where a screen's file did not arrive: `place` for a part of the page, `layer` for one that floats
 *  over it (a menu, a bottom panel, a dialog). null leaves the failure to the boundary outside. */
type MissingStandIns = { place: ComponentType; layer: ComponentType };
export const MissingPartContext = createContext<MissingStandIns | null>(null);

// The screens that failed for good, each able to be asked for anew: React.lazy keeps a failure for life.
const lostParts = new Set<() => void>();
const retryListeners = new Set<() => void>();
let stopRetryOnResume: (() => void) | null = null;

/** Told when the missing screens can be tried again (the connection or the person came back). */
export function onMissingPartsRetry(listener: () => void): () => void {
  retryListeners.add(listener);
  return () => { retryListeners.delete(listener); };
}

function retryLostParts(): void {
  if (lostParts.size === 0) return;
  for (const renew of [...lostParts]) renew();
  // A transition keeps what is on screen until the file is here.
  startTransition(() => { for (const listener of [...retryListeners]) listener(); });
}

type PartProps = { standIn: ComponentType | null; optional: boolean; onGone: () => void; children: ReactNode };

class MissingPartGuard extends Component<PartProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  private stop?: () => void;

  static getDerivedStateFromError(error: Error) { return { error }; }

  componentDidMount() { this.stop = onMissingPartsRetry(() => this.setState({ error: null })); }

  componentWillUnmount() {
    this.stop?.();
    // Closed while missing: the next opening asks again. (Only here, never while mounting: a fresh import per
    // mount attempt would suspend, fail and mount again without end.)
    if (this.state.error) this.props.onGone();
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if ((this.props.standIn || this.props.optional) && isChunkLoadError(error)) reportRenderError("MissingPart", error, info);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!isChunkLoadError(error)) throw error;
    if (this.props.optional) return null;
    if (!this.props.standIn) throw error;
    return createElement(this.props.standIn);
  }
}

/** React.lazy that survives a deploy: a chunk-load failure reloads the page
 *  once (see above) and keeps the Suspense fallback up meanwhile. A file that
 *  stays missing is this part's alone (MissingPartContext).
 *  `warm: false` keeps a large, rarely opened screen out of the offline warm-up:
 *  it is fetched when first opened.
 *  `floats`: the part is itself a menu, a bottom panel or a dialog, so it has no place in the page to speak from
 *  when missing. A file that has not arrived cannot say what it would have drawn: the declaration does
 *  (src/test/guards/floatingParts.guard.test.ts).
 *  `optional`: a part the app can do without that usually draws nothing; when missing it is left out, here and
 *  outside the workspace, and nothing around it moves. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same constraint as React.lazy
export function lazyWithReload<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  { warm = true, floats = false, optional = false }: { warm?: boolean; floats?: boolean; optional?: boolean } = {},
): LazyExoticComponent<T> {
  if (warm) unwarmed.add(factory);
  const load = async () => {
    // The screen's wording is registered before it first renders (lib/i18n dictionariesReady).
    const [mod] = await Promise.all([factory(), dictionariesReady()]);
    return mod;
  };
  const attempt = async () => {
    let failure: unknown;
    try {
      await restoreLostStyles();
      return await load();
    } catch (error) {
      if (!isChunkLoadError(error)) throw error;
      noteLostStyle(error);
      if (await reloadForStaleChunk(error)) return NEVER;
      failure = error;
    }
    // The page stays, so ask once more: a browser that keeps a failed import answers the same again.
    try {
      await restoreLostStyles();
      return await load();
    } catch (error) {
      if (!isChunkLoadError(error)) throw error;
    }
    if (await reloading) return NEVER;
    lostParts.add(renew);
    stopRetryOnResume ??= onAppResume(retryLostParts);
    throw failure;
  };
  let current = lazy(attempt);
  function renew() {
    lostParts.delete(renew);
    current = lazy(attempt);
  }
  const onGone = () => { if (lostParts.has(renew)) renew(); };
  // Reads `current` when it mounts, so a renewed part is the one asked for.
  const Current = (props: object) => createElement(current as unknown as ComponentType<object>, props);
  function Part(props: object) {
    const standIns = useContext(MissingPartContext);
    const standIn = standIns?.[floats ? "layer" : "place"] ?? null;
    return createElement(MissingPartGuard, { standIn, optional, onGone } as PartProps, createElement(Current, props));
  }
  // Used only as a component, which this is.
  return Part as unknown as LazyExoticComponent<T>;
}

/** Vite's own signal for a failed chunk or CSS preload (and, in Vite 7, a
 *  failed dynamic import of the module itself): also the plain `import()`s, which
 *  do not go through lazyWithReload, reload the page once. The failure itself is
 *  left as it is (no preventDefault: the import would then resolve undefined, and
 *  every caller would read a missing file as an empty module). Idempotent; returns
 *  an uninstaller. */
let installed: (() => void) | null = null;
export function installChunkReloadHandler(target: Window = window): () => void {
  if (installed) return installed;
  const onPreloadError = (event: Event) => {
    noteLostStyle((event as Event & { payload?: unknown }).payload);
    if (!canAutoReload()) return;
    console.warn("[chunk] a code-split file is missing (new deploy?): reloading once", (event as Event & { payload?: unknown }).payload);
    void reloadForStaleChunk((event as Event & { payload?: unknown }).payload);
  };
  target.addEventListener("vite:preloadError", onPreloadError);
  target.addEventListener("error", onStyleError, true); // a link's error does not bubble
  const stopResume = onAppResume(() => { void restoreLostStyles(); });
  installed = () => {
    target.removeEventListener("vite:preloadError", onPreloadError);
    target.removeEventListener("error", onStyleError, true);
    stopResume();
    installed = null;
  };
  return installed;
}

/** Tests: forget the in-progress attempt. */
export function resetChunkReloadForTests(): void {
  workspaceShown = false;
  reloading = null;
  lostStyles.clear();
  restoring.clear();
  lostParts.clear();
  retryListeners.clear();
  stopRetryOnResume?.();
  stopRetryOnResume = null;
  beforeReload = async () => SAFE;
}
