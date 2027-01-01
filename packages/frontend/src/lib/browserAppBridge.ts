// Make the page's own /api calls reach the worker instead of the network.
//
// Why the page's fetch and not a Service Worker: a Service Worker is stopped by the browser whenever it is idle
// and cannot hold the database; it would only be a second hop to the worker that does. The page's fetch layer is
// one object the whole app already goes through (lib/api, the sign-in client, uploads, downloads of the export).
// What it cannot see is a request the browser makes by itself — an <img src="/api/media/…">: those few GETs are
// the one thing the Service Worker is for (lib/browserAppMedia.ts, docs/architecture/browser-app.md §14).
//
// Also here: EventSource, rebuilt on the same bridge, because /api/events/stream is a fetch that never ends.

import { localCopy } from "./data";
import { BROWSER_APP_DB_PREFIX } from "@onden/markdown/contract";
import { BROUGHT_FILE_DB } from "./broughtFile";
import { BROWSER_APP_CLEAR_SAMPLES_PATH, BROWSER_APP_STATE_PATH, type BrowserAppState } from "@onden/markdown";
import { pageOrigin } from "../lib/api";
import { documentBaseUrl } from "../lib/documentAccess";
import { besideServerPage } from "./deviceMode";
import { addToast, startWorking } from "../lib/appStore";
import { downloadBlob } from "../lib/download";
import { t } from "../lib/i18n";
import { savedMessage } from "./pressFeedback";
import { forgetNotesMark } from "./browserAppDataMark";
import { forgetVerifiedAccount } from "./accountStorage";
import type { WorkerClient } from "./browserAppWorker";
import { registerModuleState } from "./moduleState";
import { hasUnkeptTyping } from "./localCopyStatus";

const BRIDGED_PATH = /^\/(api\/|health$)/;

function isBridged(url: URL): boolean {
  return url.origin === pageOrigin() && BRIDGED_PATH.test(url.pathname);
}

export function installFetchBridge(client: WorkerClient): void {
  const network = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!isBridged(url)) return network(input, init);
    const answered = url.pathname === BROWSER_APP_STATE_PATH ? withTypedText(client.request(request)) : client.request(request);
    if (isPageWrite(request.method, url.pathname)) void answered.then((response) => { if (response.ok) for (const listener of [...writeListeners]) listener(); }, () => {});
    return answered;
  };
  window.EventSource = createEventSource(client) as unknown as typeof EventSource;
  document.addEventListener("click", downloadThroughBridge, true);
}

/** The worker's save state says what its copy of the notes lacks; text typed in the editor that no queue row holds yet is
 *  not in the worker at all, and is as unsaved as a change its copy has not caught up with (lib/data/draftJournal.ts). */
async function withTypedText(answered: Promise<Response>): Promise<Response> {
  const response = await answered;
  if (!response.ok || !hasUnkeptTyping()) return response;
  const state = await response.clone().json() as BrowserAppState;
  return new Response(JSON.stringify({ ...state, unsaved: true }), { status: response.status, headers: response.headers });
}

// A write this page asked its backend for and the backend took (an ok answer to anything but a read). The exchange with the owner's
// server is not one (/api/peer/…), nor is the live-editing channel (/api/collab/…, the server's room): counting what an exchange writes
// for its bookkeeping would make every exchange look like a new change.
const writeListeners = new Set<() => void>();
// the listeners live as long as the page (the save line's); a test starts with none
registerModuleState({ name: "browserAppBridge.writeListeners", scope: "page", clear: () => { writeListeners.clear(); } });
const isPageWrite = (method: string, path: string): boolean => method !== "GET" && method !== "HEAD" && !path.startsWith("/api/peer/") && !path.startsWith("/api/collab/");

/** Hear each write this page's backend took (browserApp/NodeNotice.tsx: what is not sent to the owner's server yet). Returns the undo. */
export function onPageWrite(listener: () => void): () => void {
  writeListeners.add(listener);
  return () => { writeListeners.delete(listener); };
}

/** While the app shows the page's own copy and nothing may be edited yet (browserApp/BrowserAppShell.tsx): a tap or click on a
 *  note's text or on a field that cannot be changed calls `say` (at most once in a few seconds). Typing always starts with one.
 *  Returns the undo. */
export function onEditAttemptWhileOpening(say: () => void): () => void {
  let saidAt = 0;
  const attempt = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest(".cm-content, input[readonly], textarea[readonly]")) return;
    if (Date.now() - saidAt < 4_000) return;
    saidAt = Date.now();
    say();
  };
  document.addEventListener("pointerup", attempt, true);
  return () => document.removeEventListener("pointerup", attempt, true);
}

/** A link the page offers for download (`<a href="/api/backup/full.zip" download>`) is followed by the browser itself,
 *  which cannot reach the worker: fetch it here and hand the bytes to the browser's download. */
function downloadThroughBridge(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || !link.hasAttribute("download")) return;
  const url = new URL(link.href, documentBaseUrl());
  if (!isBridged(url)) return;
  event.preventDefault();
  // One notice for the whole job: it says the file is being made and turns into the answer (made, or not) in place,
  // so a press never leaves a "preparing" line behind after the file is already on the device.
  const notice = startWorking(t("Making your file. Your browser saves it when it is ready."));
  const failed = () => notice.fail(t("The download could not be made. Try again."));
  void saveBridgedFile(url, link.getAttribute("download") || "onden-download")
    .then((name) => { if (name) notice.done(savedMessage(name)); else failed(); })
    .catch(failed);
}

/** The browser's own download bar is easy to miss (and absent in some browsers): say that the file was made and what it is called. */
export function announceDownload(name: string): void {
  addToast(t("Downloaded \"{name}\". Keep the file somewhere safe.", { name }), "success", undefined, { inDialog: true });
}

/** Fetch `url` through the bridge and hand it to the browser's download under the name the answer gives (Content-Disposition).
 *  Resolves the file's name, or null when the worker refused. */
export async function saveBridgedFile(url: URL | string, fallbackName: string): Promise<string | null> {
  const response = await window.fetch(url);
  if (!response.ok) return null;
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(response.headers.get("content-disposition") ?? "")?.[1];
  const name = named ? decodeURIComponent(named) : fallbackName;
  downloadBlob(await response.blob(), name);
  return name;
}

const RECONNECT_MS = 1_000;

/** The part of EventSource the app uses (onopen / onmessage / onerror, addEventListener, close, readyState),
 *  reading the stream through the bridge. The worker ends the stream only when the page closes it. */
function createEventSource(client: WorkerClient) {
  return class BridgedEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;
    readonly url: string;
    readonly withCredentials: boolean;
    readyState = 0;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    private readonly abort = new AbortController();
    /** The newest `id:` seen: a stream opened again asks for what came after it. */
    private lastId: string | null = null;

    constructor(url: string | URL, init?: { withCredentials?: boolean }) {
      super();
      this.url = new URL(String(url), documentBaseUrl()).href;
      this.withCredentials = init?.withCredentials ?? false;
      void this.run();
    }

    close(): void {
      this.readyState = 2;
      this.abort.abort();
    }

    private emit(event: Event, handler: ((event: never) => void) | null): void {
      try { handler?.(event as never); } catch { /* a listener's error is its own */ }
      this.dispatchEvent(event);
    }

    private async run(): Promise<void> {
      let opened = false;
      try {
        const headers = { Accept: "text/event-stream", ...(this.lastId === null ? {} : { "Last-Event-ID": this.lastId }) };
        const response = await client.request(new Request(this.url, { headers, signal: this.abort.signal }));
        if (!response.ok || !response.body) throw new Error("stream refused");
        opened = true;
        this.readyState = 1;
        this.emit(new Event("open"), this.onopen);
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
            const frame = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            const id = /^id: ?(.*)$/m.exec(frame)?.[1];
            if (id !== undefined) this.lastId = id;
            const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
            if (data) this.emit(new MessageEvent("message", { data }), this.onmessage);
          }
        }
        throw new Error("stream ended");
      } catch {
        if (this.readyState === 2) return;
        // Like a real EventSource: a stream that was open and ended is asked for again (the live-editing channel counts on it; the live ticks close
        // theirs on the error and reconnect themselves), a request that was refused is given up.
        this.readyState = opened ? 0 : 2;
        this.emit(new Event("error"), this.onerror);
        if (!opened) return;
        await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
        if (!this.abort.signal.aborted) void this.run();
      }
    }
  };
}

/** What the worker says about its saved copy and the sample notes. */
export async function readBrowserAppState(): Promise<BrowserAppState> {
  return (await window.fetch(BROWSER_APP_STATE_PATH)).json() as Promise<BrowserAppState>;
}

/** Remove the sample notes (and only them). Resolves false when the worker refused. */
export async function removeSampleNotes(): Promise<boolean> {
  return (await window.fetch(BROWSER_APP_CLEAR_SAMPLES_PATH, { method: "POST" })).ok;
}

/** Delete the page's own databases (the offline mirror of the notes), so that nothing of the erased notes is shown again. */
export async function deletePageDatabases(): Promise<void> {
  localCopy.endBeforeErase();
  // Beside the server page (lib/deviceMode.ts) a database that is not the browser version's may hold that page's copy and what it has not sent.
  if (besideServerPage()) return;
  for (const db of (await indexedDB.databases?.()) ?? []) {
    // not the page's: the worker's copies of the notes, and a file brought from another device, read after the page loads again
    if (db.name && !db.name.startsWith(BROWSER_APP_DB_PREFIX) && db.name !== BROUGHT_FILE_DB) indexedDB.deleteDatabase(db.name);
  }
}

/** Erase this browser's copy of the notes: the saved copy, its log and files (the worker), and the page's own offline mirror, so
 *  nothing of the erased notes is shown again. Settings such as the theme stay. The one place "start over" and "make room for a
 *  file from another device" do it; the page is reloaded by the caller. */
export async function eraseBrowserCopy(client: WorkerClient): Promise<void> {
  await client.reset();
  try { await deletePageDatabases(); } catch { /* a browser that will not list its databases: the reload still starts from the packaged notes */ }
  await forgetNotesMark(); // the person's own choice: the next start is not "the notes went missing"
  forgetVerifiedAccount(); // the next start is a first open: the app waits for the worker instead of showing a copy (browserApp/BrowserAppShell.tsx)
}

/** Go to the other copy of the notes this browser holds: both stay. The page's offline mirror is of the copy being left, so it
 *  goes (it is rebuilt from whichever copy opens). The page is reloaded by the caller. */
export async function switchBrowserCopy(client: WorkerClient): Promise<void> {
  await client.useOtherCopy();
  try { await deletePageDatabases(); } catch { /* as above */ }
  forgetVerifiedAccount();
}
