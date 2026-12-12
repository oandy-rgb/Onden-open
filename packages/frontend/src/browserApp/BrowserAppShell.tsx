import { Suspense, useEffect, useState } from "react";
import { BROWSER_APP_LANG_PARAM, BROWSER_APP_LOCK, BROWSER_APP_TEMP_PARAM } from "@onden/markdown";
import { DEVICE_FILE_EMPTY_PARAM } from "@onden/markdown/contract";
import { systemLanguageTag } from "../lib/i18n";
import { Button } from "../components/ui";
import { lazyWithReload } from "../lib/lazyWithReload";
import { documentBaseUrl } from "../lib/documentAccess";
import { onPageHide } from "../lib/pageHide";
import { isTemporarySession } from "../lib/temporarySession";
import { readUrlParams, reopenWithQuery } from "../lib/pageUrl";
import { needsStartChoice } from "./startChoice";
import { readBringState, writeBringState } from "./bringNotes";
import { getApiBase, reloadPage } from "../lib/api";
import { verifiedAccountFor } from "../lib/accountStorage";
import { canHoldTabLock, holdTabLock } from "../lib/webLock";
import { beginFirstRunLanding, finishFirstRunLanding, markSampleNotesMade } from "../lib/firstRunLanding";
import { installFetchBridge, onEditAttemptWhileOpening } from "../lib/browserAppBridge";
import { declareLocalOnlyHost, setLocalHostOpening } from "../lib/localOnlyStatus";
import { answerMediaRequests, registerMediaServiceWorker, waitForMediaServing, type MediaServing } from "../lib/browserAppMedia";
import { startWorkerClient, WorkerStartFailure, type BootPhase, type WorkerClient } from "../lib/browserAppWorker";
import type { BootFailureKind } from "@onden/markdown";
import { downloadBlob } from "../lib/download";
import { notesWereLost } from "../lib/browserAppDataMark";
import { requestPersistentStorage } from "../lib/storagePersist";
import { openingEarlyText, openingReadOnlyText, startingRetryLabel, startingStalledText, startingText, STARTING_STALL_MS } from "./startingText";
import { watchNewBuild } from "./watchNewBuild";
import "./BrowserAppShell.css";

// The browser app's page: take the one-tab lock, start the worker, bridge /api to it, then mount the normal app.
// Everything is plain words on this screen — it appears before the app's own dictionary and theme are loaded.
// A browser that opened its notes before mounts the app while the worker is still starting (docs/architecture/browser-app.md §1.1).

const loadApp = () => import("../AppRoot");
const AppRoot = lazyWithReload(loadApp);
const TrialNotice = lazyWithReload(() => import("./TrialNotice"));
const TemporaryNotice = lazyWithReload(() => import("./TemporaryNotice"));
const StartChoice = lazyWithReload(() => import("./StartChoice"));
// Taking a file from another device: loaded only when the person chose it (browserApp/bringNotes.ts).
const BringNotes = lazyWithReload(() => import("./BringNotes"));
/** Built with `--start-choice` (scripts/build-browser.mjs): a first visit starts on a choice (browserApp/startChoice.ts). */
const START_CHOICE = import.meta.env.VITE_BROWSER_START_CHOICE === "true";

type Phase =
  /** `early`: the app is already mounted on the page's own copy of the notes; requests wait for the worker in the bridge. */
  | { kind: "starting"; replay: { done: number; total: number } | null; early?: boolean; step?: BootPhase }
  | { kind: "choose"; use: () => void; temporary: () => void; bring: () => void }
  /** An empty copy waiting for a file from another device; the app is not mounted (nothing writes) until the person leaves this. */
  | { kind: "bring"; client: WorkerClient; interrupted: boolean; leave: () => void }
  | { kind: "other-tab" }
  /** No Web Locks: two tabs could not be kept apart, and two writers would mix their saves into one broken copy. */
  | { kind: "no-tab-lock" }
  | { kind: "failed"; reason: BootFailureKind; client: WorkerClient }
  | { kind: "ready"; client: WorkerClient; recovered: number; upgraded: number; media: MediaServing; notesLost: boolean };

export default function BrowserAppShell() {
  const [phase, setPhase] = useState<Phase>({ kind: "starting", replay: null });
  const appShown = phase.kind === "ready" || (phase.kind === "starting" && phase.early === true);

  useEffect(() => {
    let cancelled = false;
    let stopWatching: (() => void) | undefined;
    let stopAnswering: (() => void) | undefined;
    let stopTelling: (() => void) | undefined;
    void (async () => {
      const temporary = isTemporarySession();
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
      if (!temporary && !(await holdTabLock(BROWSER_APP_LOCK))) { if (!cancelled) setPhase({ kind: "other-tab" }); return; }
      // Waiting for (or half way through) a file from another device: this start is on an empty copy, without the samples.
      const bringState = temporary ? null : readBringState();
      const workerUrl = new URL("worker.js", documentBaseUrl());
      if (bringState) workerUrl.searchParams.set(DEVICE_FILE_EMPTY_PARAM, "1");
      const store = readUrlParams().get("store");
      if (temporary) { workerUrl.searchParams.set(BROWSER_APP_TEMP_PARAM, "1"); workerUrl.searchParams.set(BROWSER_APP_LANG_PARAM, systemLanguageTag()); }
      else if (store) workerUrl.searchParams.set("store", store); // ?store=indexeddb: take the Safari path on any browser (e2e)
      // Installed while the worker starts: the first picture already needs it (lib/browserAppMedia.ts).
      const mediaWorker = registerMediaServiceWorker();
      // Opened here before (the account this device verified, lib/accountStorage.ts): the page's own copy of the notes has
      // them, so the app is mounted now and shows that copy while the worker reads the saved one. Its requests wait in the
      // worker until it is ready (worker.ts answers none before), so nothing reads or writes the notes earlier. Until then
      // nothing can be edited (lib/capabilities.ts): text typed then could be lost to a closed page or a failed start.
      // A first open (the welcome landing below), a temporary session and a file being taken in wait for the worker as before.
      const early = !temporary && !bringState && verifiedAccountFor(getApiBase()) !== null;
      const client = startWorkerClient(
        workerUrl,
        (done, total) => { if (!cancelled) setPhase({ kind: "starting", replay: { done, total }, early }); },
        (step) => { if (!cancelled) setPhase((now) => (now.kind !== "starting" || now.replay ? now : { kind: "starting", replay: null, early, step })); },
      );
      const bridge = () => {
        installFetchBridge(client);
        // Before the app mounts: no accounts, members or membership gate here (lib/hostCapabilities.ts).
        declareLocalOnlyHost();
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
        if (!cancelled) setPhase({ kind: "failed", reason: error instanceof WorkerStartFailure ? error.kind : "other", client });
        return;
      }
      // Started from the packaged database although this browser kept notes before: they went away (lib/browserAppDataMark.ts).
      const notesLost = !temporary && info.firstOpen && await notesWereLost();
      if (temporary) bridge();
      const media = await waitForMediaServing(mediaWorker);
      if (media === "reloading") return; // one ordinary reload hands the page to the Service Worker
      // Ask the browser to keep this site's data under storage pressure (the answer is shown in the trial dialog).
      // Nothing is kept in a temporary session: no request to keep it, no reload for a newer build (it would lose the writing).
      if (!temporary) {
        void requestPersistentStorage();
        // Not while a file is being taken in: a reload for a newer build would cut it off.
        if (!bringState) stopWatching = watchNewBuild();
        // Save before the page goes away or is hidden (a phone may kill the page without a second chance).
        onPageHide(() => { void client.flush(); });
      }
      const ready: Phase = { kind: "ready", client, recovered: info.recovered, upgraded: info.upgraded, media, notesLost };
      if (!cancelled) setPhase(bringState ? { kind: "bring", client, interrupted: bringState === "joining", leave: () => { stopWatching = watchNewBuild(); setPhase(ready); } } : ready);
    })();
    return () => { cancelled = true; stopWatching?.(); stopAnswering?.(); stopTelling?.(); };
  }, []);

  // The app keeps one place in the tree from its early mount to ready (it is not mounted twice); while the worker
  // re-runs a backlog of changes the opening screen covers it.
  // The opening that stops moving says so: a step that is not followed by the next one in time. Any new step (or replay
  // progress) restarts the count; the worker itself is left running, so waiting on is still possible.
  const [stalled, setStalled] = useState(false);
  const startingStep = phase.kind === "starting" ? `${phase.step ?? ""}|${phase.replay?.done ?? ""}` : null;
  useEffect(() => {
    setStalled(false);
    if (startingStep === null) return;
    const timer = setTimeout(() => setStalled(true), STARTING_STALL_MS);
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
          : <TrialNotice client={phase.client} recovered={phase.recovered} upgraded={phase.upgraded} media={phase.media} notesLost={phase.notesLost} />}
      </Suspense>
    )}
    {phase.kind === "choose" && <Suspense fallback={null}><StartChoice onUse={phase.use} onTemporary={phase.temporary} onBring={phase.bring} /></Suspense>}
    {phase.kind === "bring" && <Suspense fallback={null}><BringNotes client={phase.client} interrupted={phase.interrupted} onLeave={phase.leave} /></Suspense>}
    {phase.kind !== "choose" && phase.kind !== "bring" && phase.kind !== "ready" && (!appShown || covered) && <main className="browser-app-status">
      {phase.kind === "starting" && <p>{stalled ? startingStalledText() : startingText(phase.replay, undefined, phase.step ?? null)}</p>}
      {phase.kind === "starting" && stalled && <div className="browser-app-status-actions"><Button type="button" onClick={reloadPage}>{startingRetryLabel()}</Button></div>}
      {phase.kind === "other-tab" && (
        <>
          <h1>已在另一個分頁開啟</h1>
          <p>試用版的資料只存在這個瀏覽器，同一時間只能在一個分頁使用，否則兩邊的修改會互相蓋掉。請回到那個分頁，或關掉它再重新整理這一頁。</p>
        </>
      )}
      {phase.kind === "no-tab-lock" && (
        <>
          <h1>這個瀏覽器太舊</h1>
          <p>試用版的資料存在這個瀏覽器裡，需要瀏覽器確保同一時間只有一個分頁在寫，這個瀏覽器做不到，所以不打開存的資料（也沒有動到它）。請更新瀏覽器再開；也可以先暫時試用，關掉後什麼都不留。</p>
          <div className="browser-app-status-actions">
            <Button type="button" onClick={() => reopenWithQuery(`?${BROWSER_APP_TEMP_PARAM}=1`)}>暫時試用</Button>
          </div>
        </>
      )}
      {phase.kind === "failed" && <StartFailure reason={phase.reason} client={phase.client} />}
    </main>}
    </>
  );
}

/** Says `text` in the app's own toast; the app (and its store) is already loaded when this is called. */
const toast = (text: () => string) => () => { void import("../lib/appStore").then(({ addToast }) => addToast(text(), "info"), () => {}); };

/** The start failed: say which it is, and offer the way out that loses nothing. */
function StartFailure({ reason, client }: { reason: BootFailureKind; client: WorkerClient }) {
  const [download, setDownload] = useState<"none" | "missing" | "unreadable" | "incomplete" | "saved">("none");
  const [confirmingReset, setConfirmingReset] = useState(false);
  async function saveOldCopy() {
    const copy = await client.exportCopy();
    if (copy === null || copy === "unreadable") { setDownload(copy === null ? "missing" : "unreadable"); return; }
    setDownload(copy.complete ? "saved" : "incomplete");
    downloadBlob(copy.file, copy.complete ? "onden-old-data.tar" : "onden-old-data-incomplete.tar");
  }
  async function startOver() {
    await client.reset();
    reloadPage();
  }
  return (
    <>
      {reason === "newer-copy" && (
        <>
          <h1>這份資料比這個版本新</h1>
          <p>這個瀏覽器裡的資料是用比目前更新的版本存的。為了不弄壞它，這個版本不會打開它，也沒有動過任何資料。請重新整理載入最新版；如果還是這樣，請用原本存資料的那一版網址開啟。</p>
        </>
      )}
      {reason === "upgrade-failed" && (
        <>
          <h1>資料升級沒有成功</h1>
          <p>新版需要先把你的資料升級，但這次沒有成功。你的舊資料原封不動地留在這個瀏覽器裡，可以先下載一份留著，再重新整理試一次。</p>
        </>
      )}
      {reason === "damaged-copy" && (
        <>
          <h1>存的資料讀不出來</h1>
          <p>這個瀏覽器裡存的資料有一部分壞掉了，試用版沒辦法打開它，也沒有動過它。請先下載一份留著；之後可以重新開始，從新的試用資料開始用。</p>
        </>
      )}
      {reason === "other" && (
        <>
          <h1>試用版打不開</h1>
          <p>這個瀏覽器沒辦法開啟試用版（可能是無痕視窗、儲存空間已滿，或瀏覽器太舊）。你的資料沒有被動到。</p>
        </>
      )}
      <div className="browser-app-status-actions">
        <Button type="button" onClick={reloadPage}>重新整理</Button>
        {reason !== "other" && <Button type="button" variant="secondary" onClick={() => void saveOldCopy()}>下載舊資料</Button>}
        {reason === "damaged-copy" && !confirmingReset && <Button type="button" variant="secondary" onClick={() => setConfirmingReset(true)}>重新開始</Button>}
      </div>
      {download === "missing" && <p>找不到可以下載的舊資料。</p>}
      {download === "unreadable" && <p>存的資料讀不出來，沒辦法下載。請先別清除這個瀏覽器的資料。</p>}
      {download === "incomplete" && <p>下載不完整：最近的修改讀不出來，這份是較早存的。請先別清除這個瀏覽器的資料。</p>}
      {confirmingReset && (
        <>
          <p>重新開始會清掉這個瀏覽器裡存的資料，清掉就找不回來。{download === "saved" || download === "incomplete" ? "" : "還沒下載的話，請先按「下載舊資料」。"}</p>
          <div className="browser-app-status-actions">
            <Button type="button" variant="secondary" onClick={() => setConfirmingReset(false)}>取消</Button>
            <Button type="button" variant="danger" onClick={() => void startOver()}>清掉並重新開始</Button>
          </div>
        </>
      )}
    </>
  );
}
