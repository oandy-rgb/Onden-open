import { Suspense, useEffect, useState } from "react";
import { BROWSER_APP_LANG_PARAM, BROWSER_APP_LOCK, BROWSER_APP_TEMP_PARAM } from "@onden/markdown";
import { BROWSER_APP_HAD_NOTES_PARAM, BROWSER_APP_PLACE_PARAM, DEVICE_FILE_EMPTY_PARAM } from "@onden/markdown/contract";
import { systemLanguageTag } from "../lib/i18n";
import { Button, Link, buttonClass } from "../components/ui";
import { lazyWithReload } from "../lib/lazyWithReload";
import { documentBaseUrl } from "../lib/documentAccess";
import { goToServerPage, isSettingUpOwnCopy } from "../lib/deviceMode";
import { onPageCached, onPageHide } from "../lib/pageHide";
import { isTemporarySession } from "../lib/temporarySession";
import { readUrlParams, reopenWithQuery } from "../lib/pageUrl";
import { needsStartChoice } from "./startChoice";
import { readBringState, writeBringState } from "./bringNotes";
import { getApiBase, reloadPage } from "../lib/api";
import { deviceSignedOut, forgetDeviceSignedOut, verifiedAccountFor } from "../lib/accountStorage";
import { canHoldTabLock, holdTabLock } from "../lib/webLock";
import { beginFirstRunLanding, finishFirstRunLanding, markSampleNotesMade } from "../lib/firstRunLanding";
import { eraseBrowserCopy, installFetchBridge, onEditAttemptWhileOpening, switchBrowserCopy } from "../lib/browserAppBridge";
import { registerCopyEraser } from "../lib/copyEraser";
import { localPlace, thisPlaceFor, setLocalHostOpening } from "../lib/localOnlyStatus";
import { declareHost, declareStorageKept } from "../lib/hostCapabilities";
import { browserHostKind, pageFor } from "./hostKind";
import { answerMediaRequests, registerMediaServiceWorker, waitForMediaServing, type MediaServing } from "../lib/browserAppMedia";
import { startWorkerClient, WorkerStartFailure, type BootPhase, type BrowserOtherCopy, type WorkerClient } from "../lib/browserAppWorker";
import type { BootFailureKind } from "@onden/markdown";
import { downloadBlob } from "../lib/download";
import { notesWereLost } from "../lib/browserAppDataMark";
import { requestPersistentStorage } from "../lib/storagePersist";
import { openingEarlyText, openingReadOnlyText, startingRetryLabel, startingStalledText, startingText, STARTING_STALL_MS } from "./startingText";
import { watchNewBuild } from "./watchNewBuild";
import { keepProgram, makeRoomForNotes, switchToDownloadedProgram } from "../lib/keptProgram";
import "./BrowserAppShell.css";

// The browser app's page: take the one-tab lock, start the worker, bridge /api to it, then mount the normal app.
// Everything is plain words on this screen — it appears before the app's own dictionary and theme are loaded.
// A browser that opened its notes before mounts the app while the worker is still starting (docs/architecture/browser-app.md §1.1).

const loadApp = () => import("../AppRoot");
const AppRoot = lazyWithReload(loadApp);
const TrialNotice = lazyWithReload(() => import("./TrialNotice"), { floats: false });
const TemporaryNotice = lazyWithReload(() => import("./TemporaryNotice"), { floats: false });
// The save line of one of the owner's devices (lib/hostCapabilities.ts "localNode").
const NodeNotice = lazyWithReload(() => import("./NodeNotice"), { floats: false });
const StartChoice = lazyWithReload(() => import("./StartChoice"));
const KeepingCopy = lazyWithReload(() => import("./KeepingCopy"));
// Taking a file from another device: loaded only when the person chose it (browserApp/bringNotes.ts).
const BringNotes = lazyWithReload(() => import("./BringNotes"));
/** Built with `--start-choice` (scripts/build-browser.mjs): a first visit starts on a choice (browserApp/startChoice.ts). */
const START_CHOICE = import.meta.env.VITE_BROWSER_START_CHOICE === "true";
/** Built with `--local-node` (scripts/build-browser.mjs; off unless asked): once this browser joined the owner's server, the page is a
 *  "localNode" (lib/hostCapabilities.ts): accounts and members shown, no copy of its own (no sql.js), the save line says what is not sent. */
const LOCAL_NODE = import.meta.env.VITE_BROWSER_LOCAL_NODE === "true";

type Phase =
  /** `early`: the app is already mounted on the page's own copy of the notes; requests wait for the worker in the bridge. */
  | { kind: "starting"; replay: { done: number; total: number } | null; early?: boolean; step?: BootPhase }
  | { kind: "choose"; use: () => void; temporary: () => void; bring: () => void }
  /** An empty copy waiting for a file from another device; the app is not mounted (nothing writes) until the person leaves this. */
  | { kind: "bring"; client: WorkerClient; interrupted: boolean; leave: () => void }
  | { kind: "other-tab" }
  /** No Web Locks: two tabs could not be kept apart, and two writers would mix their saves into one broken copy. */
  | { kind: "no-tab-lock" }
  /** Setting this browser's own copy up, before the device chose it (lib/deviceMode.ts): the app is not mounted, nothing is shown of the empty copy. */
  | { kind: "keeping"; persisted: boolean }
  | { kind: "failed"; reason: BootFailureKind; client: WorkerClient; otherCopy: BrowserOtherCopy }
  | { kind: "ready"; client: WorkerClient; recovered: number; upgraded: number; media: MediaServing; notesLost: boolean; node: boolean; otherCopy: BrowserOtherCopy; unsureOfCopy: number; forOtherCopy: number }
  /** One of the owner's devices the person signed out of (lib/accountStorage.ts deviceSignedOut): the notes stay here; `signIn` goes on to `ready` with no
   *  password (the backend in this browser signs its person in by itself), so the screen says signing out is no lock. */
  | { kind: "signed-out"; signIn: () => void }
  /** Joined to the owner's server, but the browser did not promise to keep this site's data (browserApp/hostKind.ts pageFor): no device here, and
   *  nothing is mounted that could be edited; the way on is the server's own page. */
  | { kind: "online-only"; hubUrl: string };

export default function BrowserAppShell() {
  const place = thisPlaceFor(true);
  const [phase, setPhase] = useState<Phase>({ kind: "starting", replay: null });
  const appShown = phase.kind === "ready" || (phase.kind === "starting" && phase.early === true);

  useEffect(() => {
    let cancelled = false;
    let stopWatching: (() => void) | undefined;
    let stopAnswering: (() => void) | undefined;
    const temporary = isTemporarySession();
    // The back/forward cache keeps a page frozen with its lock and its worker, so the next page of this tab (the same
    // address again, a bookmark) found the lock taken. Going in there is closing the tab here — the worker ends and the
    // lock goes — and coming back is opening it again; what was not saved is in the worker's log, as after a close
    // (#2165). The page's own half (its local copy and the locks of writes it was sending) is BuilderWorkspace's, for the
    // server's page too. The saves of the same pagehide no longer reach the worker: they live in the page's queue row and
    // unconfirmed record (writeQueue.ts recordWrite, submitWrite), which the next start sends. A device's page
    // (localNode) keeps no queue of its own: for it this is the same as closing the tab.
    // A temporary session takes no lock and keeps its writing only in the worker, so the cache may keep it whole.
    const leaving = new AbortController();
    let releaseLock: (() => void) | null = null;
    let liveClient: WorkerClient | null = null;
    const stopCaching = temporary ? undefined : onPageCached({
      leave: () => { leaving.abort(); liveClient?.end(); releaseLock?.(); },
      back: reloadPage,
    });
    let stopTelling: (() => void) | undefined;
    let stopKeeping: (() => void) | undefined;
    void (async () => {
      if (needsStartChoice({ enabled: START_CHOICE, temporary, askedForApp: readUrlParams().get("app") === "1", hadNotes: START_CHOICE && !temporary && await notesWereLost() })) {
        await new Promise<void>((proceed) => {
          if (!cancelled) setPhase({ kind: "choose", use: proceed, temporary: () => reopenWithQuery(`?${BROWSER_APP_TEMP_PARAM}=1`), bring: () => { writeBringState("pending"); proceed(); } });
        });
        if (cancelled) return;
        setPhase({ kind: "starting", replay: null });
      }
      // A temporary session shares nothing with an ordinary one (no saved copy, no journal), so it neither needs the
      // one-tab lock nor may be kept out by an ordinary tab holding it.
      // Without Web Locks a second tab could not be kept out, and two tabs writing the saved copy mix their changes into one
      // the database cannot open (snapshotStore.ts): the saved copy is not opened at all; a temporary session still works.
      if (!temporary && !canHoldTabLock()) { if (!cancelled) setPhase({ kind: "no-tab-lock" }); return; }
      // Kept out while another tab has it; it opens here by itself once that tab is closed.
      let waitedForAnotherTab = false;
      if (!temporary) {
        releaseLock = await holdTabLock(BROWSER_APP_LOCK, { whileWaiting: () => { waitedForAnotherTab = true; if (!cancelled) setPhase({ kind: "other-tab" }); }, signal: leaving.signal });
        if (!releaseLock || cancelled || leaving.signal.aborted) { releaseLock?.(); return; }
        setPhase({ kind: "starting", replay: null });
      }
      // A newer build that is all here takes this page over now, while nothing is open to lose (lib/keptProgram.ts).
      if (!temporary && await switchToDownloadedProgram(waitedForAnotherTab)) return;
      // Waiting for (or half way through) a file from another device: this start is on an empty copy, without the samples.
      const bringState = temporary ? null : readBringState();
      const workerUrl = new URL("worker.js", documentBaseUrl());
      // setting the own copy up: an empty copy, without the samples (the join takes only an empty one)
      const keeping = isSettingUpOwnCopy();
      if (bringState || keeping) workerUrl.searchParams.set(DEVICE_FILE_EMPTY_PARAM, "1");
      workerUrl.searchParams.set(BROWSER_APP_PLACE_PARAM, localPlace());
      const store = readUrlParams().get("store");
      if (temporary) { workerUrl.searchParams.set(BROWSER_APP_TEMP_PARAM, "1"); workerUrl.searchParams.set(BROWSER_APP_LANG_PARAM, systemLanguageTag()); }
      else if (store) workerUrl.searchParams.set("store", store); // ?store=indexeddb: take the Safari path on any browser (e2e)
      // Where the worker may not start a new copy (backend browser/notesHome.ts): it cannot read the page's mark itself.
      if (!temporary && await notesWereLost()) workerUrl.searchParams.set(BROWSER_APP_HAD_NOTES_PARAM, "1");
      // Installed while the worker starts: the first picture already needs it (lib/browserAppMedia.ts).
      const mediaWorker = registerMediaServiceWorker();
      // Opened here before (the account this device verified, lib/accountStorage.ts): the page's own copy of the notes has
      // them, so the app is mounted now and shows that copy while the worker reads the saved one. Its requests wait in the
      // worker until it is ready (worker.ts answers none before), so nothing reads or writes the notes earlier. Until then
      // nothing can be edited (lib/capabilities.ts): text typed then could be lost to a closed page or a failed start.
      // A first open (the welcome landing below), a temporary session and a file being taken in wait for the worker as before.
      // Not in a build that may be a device: what the page shows early is its own copy, which a device has none of, and which kind
      // the page is (lib/hostCapabilities.ts) is known only once the worker says whether it joined.
      const early = !LOCAL_NODE && !temporary && !bringState && verifiedAccountFor(getApiBase()) !== null;
      const client = startWorkerClient(
        workerUrl,
        (done, total) => { if (!cancelled) setPhase({ kind: "starting", replay: { done, total }, early }); },
        (step) => { if (!cancelled) setPhase((now) => (now.kind !== "starting" || now.replay ? now : { kind: "starting", replay: null, early, step })); },
      );
      liveClient = client;
      const bridge = () => {
        installFetchBridge(client);
        registerCopyEraser(() => eraseBrowserCopy(client));
        // Before the app mounts: no accounts, members or membership gate here (lib/hostCapabilities.ts). A build that may be a
        // device declares once the worker is ready (below).
        if (!LOCAL_NODE || temporary) declareHost("localTrial");
        stopAnswering = answerMediaRequests(client);
      };
      if (!temporary) {
        // Bridged first: the app's code asks for the session as it loads, and that request must wait in the worker,
        // not reach the static host. Then the code downloads while the worker starts.
        bridge();
        void loadApp().catch(() => {});
        if (early && !cancelled) {
          setLocalHostOpening(true);
          const stopAttempts = onEditAttemptWhileOpening(toast(openingReadOnlyText));
          // A standing line, so the read-only phase is visible before anyone tries to type; it ends with the opening.
          const standing = import("../lib/appStore").then(({ startWorking }) => startWorking(openingEarlyText()), () => null);
          stopTelling = () => { stopAttempts(); void standing.then((notice) => notice?.dismiss()); };
          setPhase({ kind: "starting", replay: null, early });
        }
      }
      let info: Awaited<WorkerClient["ready"]>;
      try {
        info = await client.ready;
        // Read by e2e/browser-app/measure.mjs; the one place the start-up cost is told.
        console.info(`[browser-app] worker ready in ${info.bootMs} ms (${info.firstOpen ? "first open, packaged database" : "saved copy"}; saved in ${info.store}; upgraded ${info.upgraded}, recovered ${info.recovered})`);
        // The first open made sample notes: the app lands on the welcome one, not an empty journal page.
        if (info.welcomeNoteId) { beginFirstRunLanding(); finishFirstRunLanding(info.welcomeNoteId); if (info.firstOpen && !info.temporary) markSampleNotesMade(); }
        stopTelling?.();
        setLocalHostOpening(false); // only a start that worked: after a failed one the app is taken away, nothing is edited
      } catch (error) {
        stopTelling?.();
        console.warn(`[browser-app] the start failed: ${error instanceof Error ? error.message : String(error)}`); // for whoever reads the console; the page says it in words
        if (!cancelled) setPhase({ kind: "failed", reason: error instanceof WorkerStartFailure ? error.kind : "other", client, otherCopy: error instanceof WorkerStartFailure ? error.otherCopy : "none" });
        return;
      }
      // Started from the packaged database although this browser kept notes before: they went away (lib/browserAppDataMark.ts).
      const notesLost = !temporary && info.firstOpen && await notesWereLost();
      if (temporary) bridge();
      const media = await waitForMediaServing(mediaWorker);
      if (media === "reloading") return; // one ordinary reload hands the page to the Service Worker
      // Ask the browser to keep this site's data under storage pressure (the answer is shown in the local edition dialog).
      // Nothing is kept in a temporary session: no request to keep it, no reload for a newer build (it would lose the writing).
      // A build that may be a device waits for the answer: without the promise a joined browser is no device (browserApp/hostKind.ts pageFor), and on a
      // device a commit counts as kept only with it (lib/hostCapabilities.ts "keepsSavesHere"); both are known before the app mounts.
      const persisted = temporary ? null : requestPersistentStorage();
      if (!temporary) {
        // Not while a file is being taken in: a reload for a newer build would cut it off.
        if (!bringState) stopWatching = watchNewBuild();
        // Save before the page goes away or is hidden (a phone may kill the page without a second chance).
        onPageHide(() => { void client.flush(); });
        // The notes come before the program's copy: a save that found no space gets that copy's space.
        client.onSaveState((state) => { void makeRoomForNotes(state, () => client.flush()); });
      }
      if (keeping) {
        const kept = await persisted;
        if (cancelled) return;
        if (kept === true) stopKeeping = keepProgram(); // the choice waits for the whole program to be here
        setPhase({ kind: "keeping", persisted: kept === true });
        return;
      }
      // Before the app mounts (it mounts on "ready"): which kind of page this is, from the worker (browserApp/hostKind.ts).
      let node = false;
      if (LOCAL_NODE && !temporary) {
        const kept = await persisted;
        const page = pageFor(await browserHostKind(client), kept);
        if (page.kind === "onlineOnly") { if (!cancelled) setPhase({ kind: "online-only", hubUrl: page.hubUrl }); return; }
        declareStorageKept(kept);
        declareHost(page.kind, page.hubUrl);
        node = page.kind === "localNode";
      }
      // Last, so that fetching the rest of the program never delays showing the notes. Not the app (its files are on the
      // device) and not a temporary session (it leaves nothing behind).
      if (!temporary && localPlace() !== "app") stopKeeping = keepProgram();
      const ready: Phase = { kind: "ready", client, recovered: info.recovered, upgraded: info.upgraded, media, notesLost, node, otherCopy: info.otherCopy, unsureOfCopy: info.unsureOfCopy, forOtherCopy: info.forOtherCopy };
      if (!cancelled && node && deviceSignedOut()) { setPhase({ kind: "signed-out", signIn: () => { forgetDeviceSignedOut(); setPhase(ready); } }); return; }
      if (!cancelled) setPhase(bringState ? { kind: "bring", client, interrupted: bringState === "joining", leave: () => { stopWatching = watchNewBuild(); setPhase(ready); } } : ready);
    })();
    return () => { cancelled = true; stopWatching?.(); stopAnswering?.(); stopTelling?.(); stopCaching?.(); stopKeeping?.(); };
  }, []);

  // The app keeps one place in the tree from its early mount to ready (it is not mounted twice); while the worker
  // re-runs a backlog of changes the opening screen covers it.
  // The opening that stops moving says so: a step that is not followed by the next one in time. Any new step (or replay
  // progress) restarts the count; the worker itself is left running, so waiting on is still possible. The timer records
  // which step it stalled on, so a later step reads as not stalled without resetting state from the effect.
  const [stalledAt, setStalledAt] = useState<string | null>(null);
  const startingStep = phase.kind === "starting" ? `${phase.step ?? ""}|${phase.replay?.done ?? ""}` : null;
  const stalled = startingStep !== null && stalledAt === startingStep;
  useEffect(() => {
    if (startingStep === null) return;
    const timer = setTimeout(() => setStalledAt(startingStep), STARTING_STALL_MS);
    return () => clearTimeout(timer);
  }, [startingStep]);
  const covered = phase.kind === "starting" && phase.replay !== null && phase.replay.total > 0;
  return (
    <>
    {appShown && <div className={covered ? "browser-app-frame browser-app-frame-covered" : "browser-app-frame"}><Suspense fallback={null}><AppRoot /></Suspense></div>}
    {phase.kind === "ready" && (
      <Suspense fallback={null}>
        {isTemporarySession()
          ? <TemporaryNotice client={phase.client} media={phase.media} />
          : phase.node ? <NodeNotice client={phase.client} />
          : <TrialNotice client={phase.client} recovered={phase.recovered} upgraded={phase.upgraded} media={phase.media} notesLost={phase.notesLost} otherCopy={phase.otherCopy} unsureOfCopy={phase.unsureOfCopy} forOtherCopy={phase.forOtherCopy} />}
      </Suspense>
    )}
    {phase.kind === "choose" && <Suspense fallback={null}><StartChoice onUse={phase.use} onTemporary={phase.temporary} onBring={phase.bring} /></Suspense>}
    {phase.kind === "bring" && <Suspense fallback={null}><BringNotes client={phase.client} interrupted={phase.interrupted} onLeave={phase.leave} /></Suspense>}
    {phase.kind === "keeping" && <Suspense fallback={null}><KeepingCopy persisted={phase.persisted} /></Suspense>}
    {phase.kind !== "choose" && phase.kind !== "bring" && phase.kind !== "keeping" && phase.kind !== "ready" && (!appShown || covered) && <main className="browser-app-status">
      {phase.kind === "online-only" && (
        <>
          <h1>這裡只能連線使用</h1>
          <p>{place}沒有答應保留 Onden 的資料，可能在空間不夠時清掉，所以這裡不當成你的裝置：只能連線使用，斷網時不能編輯。{place}裡已有的資料沒有動。</p>
          <p>怎麼改：把這個網頁安裝成 App（加到主畫面），或在網站設定裡允許保留資料，然後重新整理。</p>
          <div className="browser-app-status-actions">
            <Link className={buttonClass("primary")} href={phase.hubUrl} onClick={(event) => { event.preventDefault(); void goToServerPage(phase.hubUrl); }}>到伺服器的網頁繼續</Link>
            <Button type="button" onClick={() => reloadPage()}>重新整理</Button>
          </div>
        </>
      )}
      {phase.kind === "signed-out" && (
        <>
          <h1>你已登出</h1>
          <p>這台的筆記還留在{place}裡，沒有刪掉；這一頁開著時也照常和你的伺服器同步。</p>
          <p>登出不是上鎖：用{place}的任何人按下面的按鈕，都能再打開這些筆記，不用密碼。在別人也會用的電腦上，要把筆記從這台拿掉：回到筆記，在設定的「資料與備份」按「改回連著伺服器」。這只清掉現在打開的這一份；{place}裡若還有另一份筆記（以前換過的那一份），它不會一起清掉。</p>
          <div className="browser-app-status-actions">
            <Button type="button" onClick={phase.signIn}>回到筆記</Button>
          </div>
        </>
      )}
      {phase.kind === "starting" && <p>{stalled ? startingStalledText() : startingText(phase.replay, undefined, phase.step ?? null)}</p>}
      {phase.kind === "starting" && stalled && <div className="browser-app-status-actions"><Button type="button" onClick={reloadPage}>{startingRetryLabel()}</Button></div>}
      {phase.kind === "other-tab" && (
        <>
          <h1>已在另一個分頁開啟</h1>
          <p>資料存在{place}，同一時間只能在一個分頁使用，否則兩邊的修改會互相蓋掉。請回到那個分頁；關掉它之後，這一頁會自己打開。</p>
        </>
      )}
      {phase.kind === "no-tab-lock" && (
        <>
          <h1>無法保護同時開啟的資料</h1>
          <p>{place}無法確保同一時間只有一個分頁在寫，所以沒有開啟或更動資料。請更新後再開；也可以先暫時試用，關掉後什麼都不留。</p>
          <div className="browser-app-status-actions">
            <Button type="button" onClick={() => reopenWithQuery(`?${BROWSER_APP_TEMP_PARAM}=1`)}>暫時試用</Button>
          </div>
        </>
      )}
      {phase.kind === "failed" && <StartFailure reason={phase.reason} client={phase.client} otherCopy={phase.otherCopy} />}
    </main>}
    </>
  );
}

/** Says `text` in the app's own toast; the app (and its store) is already loaded when this is called. */
const toast = (text: () => string) => () => { void import("../lib/appStore").then(({ addToast }) => addToast(text(), "info"), () => {}); };

/** The start failed: say which it is, and offer the way out that loses nothing. */
function StartFailure({ reason, client, otherCopy }: { reason: BootFailureKind; client: WorkerClient; otherCopy: BrowserOtherCopy }) {
  const place = thisPlaceFor(true);
  const [download, setDownload] = useState<"none" | "missing" | "unreadable" | "incomplete" | "saved">("none");
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetFailed, setResetFailed] = useState(false);
  // The second copy this browser holds: the way back to notes that open, without erasing anything (backend browser/notesHome.ts).
  const [switching, setSwitching] = useState<"no" | "confirming" | "busy" | "failed">("no");
  async function openOtherCopy() {
    setSwitching("busy");
    try {
      await switchBrowserCopy(client);
      reloadPage();
    } catch {
      setSwitching("failed");
    }
  }
  async function saveOldCopy() {
    const copy = await client.exportCopy();
    if (copy === null || copy === "unreadable") { setDownload(copy === null ? "missing" : "unreadable"); return; }
    setDownload(copy.complete ? "saved" : "incomplete");
    downloadBlob(copy.file, copy.complete ? "onden-old-data.tar" : "onden-old-data-incomplete.tar");
  }
  async function startOver() {
    setResetFailed(false);
    try { await client.reset(); } catch { setResetFailed(true); return; }
    reloadPage();
  }
  return (
    <>
      {reason === "newer-copy" && (
        <>
          <h1>這份資料比這個版本新</h1>
          <p>{place}的資料是用比目前更新的版本存的。為了不弄壞它，這個版本不會打開它，也沒有動過任何資料。{localPlace() === "app" ? "請把 App 更新到最新版。" : "請重新整理載入最新版；如果還是這樣，請用原本存資料的那一版網址開啟。"}</p>
        </>
      )}
      {reason === "upgrade-failed" && (
        <>
          <h1>資料升級沒有成功</h1>
          <p>新版需要先把你的資料升級，但這次沒有成功。你的舊資料原封不動地留在{place}，可以先下載一份留著，再重新整理試一次。</p>
        </>
      )}
      {reason === "damaged-copy" && (
        <>
          <h1>存的資料讀不出來</h1>
          <p>{place}裡存的資料有一部分壞掉了，本機版沒辦法打開它，也沒有動過它。請先下載一份留著；之後可以重新開始，從新的試用資料開始用。</p>
        </>
      )}
      {reason === "unreachable-copy" && (
        <>
          <h1>現在打不開存筆記的地方</h1>
          <p>你的筆記存在{place}的另一種儲存空間裡，這次打不開。這裡沒有另外開一份空的，也沒有動任何資料。</p>
          <p>請重新整理再試。如果最近改過網站資料或檔案存取的設定，請改回來；儲存空間滿了也可能這樣。</p>
        </>
      )}
      {reason === "not-downloaded" && (
        <>
          <h1>程式沒有下載完</h1>
          <p>Onden 的程式有一部分沒有下載到，所以還打不開。你的資料沒有被動到。請確認網路，再重新整理。</p>
        </>
      )}
      {reason === "other" && (
        <>
          <h1>本機版打不開</h1>
          <p>{place}沒辦法開啟本機版（可能是無痕視窗、儲存空間已滿，或系統太舊）。你的資料沒有被動到。</p>
        </>
      )}
      {otherCopy !== "none" && (
        <p>{otherCopy === "readable"
          ? `${place}裡還有另一份筆記，可以改打開那一份。兩份都會留著，之後也能切回這一份。`
          : `${place}裡還有另一份筆記，但它也讀不出來。`}</p>
      )}
      <div className="browser-app-status-actions">
        <Button type="button" onClick={reloadPage}>重新整理</Button>
        {otherCopy !== "none" && switching !== "confirming" && (
          <Button type="button" variant="secondary" disabled={switching === "busy"} onClick={() => (otherCopy === "damaged" ? setSwitching("confirming") : void openOtherCopy())}>打開另一份</Button>
        )}
        {reason !== "other" && reason !== "not-downloaded" && reason !== "unreachable-copy" && <Button type="button" variant="secondary" onClick={() => void saveOldCopy()}>下載舊資料</Button>}
        {reason === "damaged-copy" && !confirmingReset && <Button type="button" variant="secondary" onClick={() => setConfirmingReset(true)}>重新開始</Button>}
      </div>
      {switching === "confirming" && (
        <>
          <p>另一份讀不出來，打開後會看到和這裡一樣的說明。到時候可以從那裡切回這一份，兩份都不會被刪掉。</p>
          <div className="browser-app-status-actions">
            <Button type="button" variant="secondary" onClick={() => setSwitching("no")}>取消</Button>
            <Button type="button" variant="secondary" onClick={() => void openOtherCopy()}>仍要打開另一份</Button>
          </div>
        </>
      )}
      {switching === "failed" && <p>沒能切換到另一份，兩份都沒有被動到。請重新整理再試。</p>}
      {download === "missing" && <p>找不到可以下載的舊資料。</p>}
      {download === "unreadable" && <p>存的資料讀不出來，沒辦法下載。請先別清除{place}的資料。</p>}
      {download === "incomplete" && <p>下載不完整：最近的修改讀不出來，這份是較早存的。請先別清除{place}的資料。</p>}
      {resetFailed && <p role="alert">沒能清掉{place}裡存的資料。請重新整理後再試一次。</p>}
      {confirmingReset && (
        <>
          <p>重新開始會清掉{place}裡存的資料，清掉就找不回來。{download === "saved" || download === "incomplete" ? "" : "還沒下載的話，請先按「下載舊資料」。"}</p>
          <div className="browser-app-status-actions">
            <Button type="button" variant="secondary" onClick={() => setConfirmingReset(false)}>取消</Button>
            <Button type="button" variant="danger" onClick={() => void startOver()}>清掉並重新開始</Button>
          </div>
        </>
      )}
    </>
  );
}
