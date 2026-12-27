// The PDFs of the notes opened lately are fetched before they are asked for: which connection may be used for that, which
// notes, and when. Fetching, permission, size and clearing are lib/pdfCopies' (keepInAdvance). Loaded on use, once the
// workspace is up and checked.
import { notePagesFiles, notePagesOf } from "@onden/markdown/note-pages";
import { boundAccountId } from "./accountStorage";
import { getNode, getOpenWorkspaceId } from "./appStore";
import { connectionType, isBrowserOnline, onConnectionChange, prefersSavedData } from "./browserNetwork";
import { onIdle, reads } from "./data";
import { getFrecency } from "./frecency";
import { onWindow } from "./globalEvents";
import { hostKind } from "./hostCapabilities";
import { isCoarsePointer } from "./mediaQuery";
import { registerModuleState } from "./moduleState";
import { keepInAdvance, stopKeepInAdvance } from "./pdfCopies";
import { PREFS, getPref } from "./prefs";

/** How many of the notes opened last are looked at. */
const RECENT_NOTES = 5;
/** The screen just arrived at has the line first; a viewer that has it is asked about again after this long. */
const AHEAD_DELAY_MS = 5000;
const AHEAD_RETRY_MS = 30_000;

/** Whether a PDF nobody asked for may be downloaded now: the one place this is decided. "auto" (the default): a computer
 *  (a mouse or trackpad is its pointer) unless the browser says the connection is a metered kind; a phone or tablet only
 *  when the browser says Wi-Fi or a cable, so never where it cannot tell; never with Data Saver on. */
function mayFetchAhead(): boolean {
  const choice = getPref(PREFS.pdfAhead);
  if (choice === "never" || !isBrowserOnline()) return false;
  if (choice === "always") return true;
  if (prefersSavedData()) return false;
  const type = connectionType();
  if (type === "wifi" || type === "ethernet") return true;
  return !isCoarsePointer() && type !== "cellular" && type !== "bluetooth" && type !== "wimax";
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(() => onIdle(done), ms));

/** The ids of the notes opened last on this device that are still in the open workspace, the latest first. */
function recentlyOpened(): string[] {
  return Object.entries(getFrecency()).sort(([, a], [, b]) => b.t - a.t).map(([id]) => id).filter((id) => getNode(id)).filter((_, at) => at < RECENT_NOTES);
}

async function filesOf(noteId: string): Promise<string[]> {
  const pages = notePagesOf(await reads.notes.attributeValues(noteId, ["note_pages", "pdf_url"] as const));
  return pages ? notePagesFiles(pages) : [];
}

let ran = false;
let unwatch: (() => void) | null = null;
registerModuleState({ name: "pdfAhead", scope: "account", clear: () => { ran = false; unwatch?.(); unwatch = null; } });

/** The connection or the choice changed: a download no longer allowed is ended at once. */
export function recheckPdfAhead(): void {
  if (!mayFetchAhead()) stopKeepInAdvance();
}

/** Listen once: a connection that stops being usable ends the download; one that becomes usable starts the pass the start
 *  of the app could not. The choice changed in another tab counts too. */
function watch(delayMs: number, retryMs: number): void {
  if (unwatch) return;
  const offConnection = onConnectionChange(() => {
    recheckPdfAhead();
    void fetchRecentPdfsAhead(delayMs, retryMs); // does nothing once a pass has started
  });
  const offStorage = onWindow("storage", (event) => { if (event.key === PREFS.pdfAhead.key) recheckPdfAhead(); });
  unwatch = () => { offConnection(); offStorage(); };
}

/** One pass per page and account, one file at a time, while idle; started when the connection first allows it. Ends early
 *  when the account or workspace changes or the connection stops being one to use. */
export async function fetchRecentPdfsAhead(delayMs = AHEAD_DELAY_MS, retryMs = AHEAD_RETRY_MS): Promise<void> {
  if (hostKind() !== "server" || !globalThis.caches || !boundAccountId()) return;
  watch(delayMs, retryMs);
  if (ran || !mayFetchAhead()) return;
  ran = true;
  const account = boundAccountId();
  const workspace = getOpenWorkspaceId();
  const goOn = () => boundAccountId() === account && getOpenWorkspaceId() === workspace && mayFetchAhead();
  await wait(delayMs);
  for (const noteId of recentlyOpened()) {
    if (!goOn()) return;
    let files: string[];
    try { files = await filesOf(noteId); } catch { continue; }
    for (const file of files) {
      if (!goOn()) return;
      let outcome = await keepInAdvance(file);
      while (outcome === "later") {
        await wait(retryMs);
        if (!goOn()) return;
        outcome = await keepInAdvance(file);
      }
      if (outcome === "stopped") return;
    }
  }
}
