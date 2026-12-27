// The PDFs of the notes opened lately are fetched before they are asked for: which connection may be used for that, which
// notes, and when. Fetching, permission, size and clearing are lib/pdfCopies' (keepInAdvance). Loaded on use, once the
// workspace is up and checked.
import { notePagesFiles, notePagesOf } from "@onden/markdown/note-pages";
import { boundAccountId } from "./accountStorage";
import { getNode, getOpenWorkspaceId } from "./appStore";
import { connectionType, isBrowserOnline, prefersSavedData } from "./browserNetwork";
import { onIdle, reads } from "./data";
import { getFrecency } from "./frecency";
import { hostKind } from "./hostCapabilities";
import { isCoarsePointer } from "./mediaQuery";
import { registerModuleState } from "./moduleState";
import { keepInAdvance } from "./pdfCopies";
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
registerModuleState({ name: "pdfAhead", scope: "account", clear: () => { ran = false; } });

/** One pass per page and account, one file at a time, while idle. Ends early when the account or workspace changes or the
 *  connection stops being one to use. */
export async function fetchRecentPdfsAhead(delayMs = AHEAD_DELAY_MS, retryMs = AHEAD_RETRY_MS): Promise<void> {
  if (ran || hostKind() !== "server" || !globalThis.caches || !boundAccountId() || !mayFetchAhead()) return;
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
      while (await keepInAdvance(file) === "later") {
        await wait(retryMs);
        if (!goOn()) return;
      }
    }
  }
}
