import { useEffect, useRef, useState } from "react";
import { readWithDeadline } from "../../lib/api";
import { localCopy } from "../../lib/data";
import { newerShellWaiting, rememberLoadedFiles } from "../../lib/rememberLoadedFiles";

/** What each landing screen needs before it is worth drawing. The other group is not on the first screen: the board
 *  (the React Flow library, the Markdown renderer for cards, the ink engine) is a few hundred KB the note editor never reads. */
const NOTES_SCREEN = [() => import("../OverviewEditorHost"), () => import("../NodeInspector")] as const;
const BOARD_SCREEN = [() => import("../KnowledgeWorkspace"), () => import("../BoardController")] as const;

/** After the first screen has drawn: its editor is ready for typing a moment later. */
const LATER_AFTER_MS = 2_500;

/** True when every chunk loaded (false: one failed, or the read deadline passed). */
const loadAll = (loaders: ReadonlyArray<() => Promise<unknown>>, signal: AbortSignal) =>
  readWithDeadline(() => Promise.all(loaders.map((load) => load().then(() => true, () => false))), signal)
    .then((loaded) => loaded.every(Boolean), () => false);

/** Called before the workspace mounts, so before this build opens (and writes) the local copy. A newer copy is refused
 *  by an older build (lib/localDbSchema refuseCopyFromNewerBuild), so the offline shell must not stay older than the
 *  copy: when a newer page waits beside the shell, the notes screen's code and the local database worker are loaded and
 *  the service worker is told this build runs, without waiting for the board (which then may not open offline). Never
 *  rejects; bounded by the read deadline, and a chunk that does not load leaves the shell as it was. */
export async function confirmBuildRuns(): Promise<void> {
  await readWithDeadline(async () => {
    if (!(await newerShellWaiting())) return;
    await Promise.all(NOTES_SCREEN.map((load) => load()));
    await localCopy.loadWorker();
    await rememberLoadedFiles({ ran: true });
  }).catch(() => {});
}

/** Load the chunks of the screen the page opens on, so it draws once, not in pieces; true when they have loaded (or
 *  failed / hit the read deadline — they retry on use). The other screen's chunks load after that, when the page is idle,
 *  so a first switch to the board is usually instant. `settled` is true once both groups have finished (the offline
 *  warm-up waits for it); when all of them loaded, the service worker is told again that this build runs (public/sw.js;
 *  confirmBuildRuns above is the first telling). */
export function useWorkspaceChunks(landsOnBoard = false): { ready: boolean; settled: boolean } {
  const [state, setState] = useState({ ready: false, settled: false });
  const first = useRef(landsOnBoard);
  useEffect(() => {
    const unmounted = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const [now, later] = first.current ? [BOARD_SCREEN, NOTES_SCREEN] : [NOTES_SCREEN, BOARD_SCREEN];
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    void loadAll(now, unmounted.signal).then((firstWhole) => {
      if (unmounted.signal.aborted) return;
      setState({ ready: true, settled: false });
      const rest = () => void loadAll(later, unmounted.signal).then((laterWhole) => {
        if (unmounted.signal.aborted) return;
        if (firstWhole && laterWhole) void rememberLoadedFiles({ ran: true });
        setState({ ready: true, settled: true });
      });
      // Not at once: parsing the other screen's code would take the main thread from the first screen's own work.
      timer = setTimeout(() => {
        if (unmounted.signal.aborted) return;
        if (typeof ric === "function") ric(rest, { timeout: 3_000 });
        else rest();
      }, LATER_AFTER_MS);
    });
    return () => { unmounted.abort(); clearTimeout(timer); };
  }, []);
  return state;
}

/** Once the workspace is up and checked, fetch the other main screens' code on
 *  idle so the service worker can keep them for offline use (lib/offlineWarmup),
 *  and the PDFs of the notes opened lately (lib/pdfAhead).
 *  The warm-up's own list of loaders is fetched then too, not at boot; when that
 *  fetch fails (offline) nothing is warmed, as the warm-up itself would decide. */
export function useOfflineWarmup(settled: boolean) {
  useEffect(() => {
    if (!settled) return;
    void import("../../lib/offlineWarmup").then((m) => m.scheduleOfflineWarmup(), () => undefined);
    void import("../../lib/pdfAhead").then((m) => m.fetchRecentPdfsAhead(), () => undefined);
  }, [settled]);
}
