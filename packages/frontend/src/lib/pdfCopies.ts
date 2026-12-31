// "Give me this attachment's content" for a PDF: the copy kept on this device when the server says it is still the one and this
// account may still read it, else the address, opened as ever (the viewer draws while the file arrives), and kept once the whole
// file is here. A viewer's file is never downloaded a second time for the copy. The one download this module makes itself is
// `keepInAdvance`, for a file nobody is viewing (which files, and on what connection, is lib/pdfAhead's). Who may read, how
// much is kept, what goes first and when the copies are dropped all stay in here (and lib/keptPdfSpace).
//
// Permission: with a copy, the server is asked first (HEAD with If-None-Match; routes/media.ts runs canReadMedia before it
// compares), and nothing of the copy is shown until it answered. 304: the copy. 404 / 403: the copy goes and nothing is shown.
// 401 (and the invite_required 409): every copy goes. No answer (offline, a timeout) or a server in trouble (5xx, 408, 429) says
// nothing about permission: the copy of this server, workspace and account is shown. So access taken away while offline takes
// effect at the next opening that reaches the server.
//
// Keeping: the server is asked again once the bytes are all here, so a file refused while it was on its way is not kept. A refusal
// also leaves a mark in the store: a copy being stored right then (this tab or another) reads it afterwards and takes itself out.
//
// Only a page whose files are on a server somewhere else keeps copies: the browser version already has them on this device, a
// temporary session has no Cache Storage, and a page with no signed-in account (a published page) keeps nothing.
import { MEDIA_URL_PREFIX, isMediaId } from "@onden/markdown";
import { boundAccountId, getAccountStorageScope } from "./accountStorage";
import { accessRefusalOf, notifyAccessRevoked } from "./accessRevoked";
import { ApiError, getApiBase, readErrorBody, serverMayAnswerLater } from "./api";
import { getOpenWorkspaceId } from "./appStore";
import { reads } from "./data";
import { onWindow } from "./globalEvents";
import { hostKind } from "./hostCapabilities";
import { KEPT_PDF_CACHE, dropKeptPdfs, keptPdfAccountPrefix, KEPT_PDFS_DROPPED } from "./keptPdfSpace";
import { registerModuleState } from "./moduleState";
import { randomUUID } from "./uuid";

/** The most the copies take together; past it the one not viewed for longest goes first. A larger file is not kept. */
const KEPT_PDF_MAX_BYTES = 200 * 1024 * 1024;
/** How long an answer of the server is waited for (headers only) before it counts as none. */
const KEPT_PDF_ASK_MS = 8000;
/** A larger file is not fetched in advance: opening it fetches it, and then it is kept like any other. */
const AHEAD_MAX_FILE_BYTES = 50 * 1024 * 1024;

interface AttachmentContent {
  /** A Blob to read (each reader takes its own bytes), or the address to open as ever. */
  source: Blob | string;
  /** For a viewer that opened `source`: `read` gives the whole file once it is here, and it is kept. Nothing to do for a Blob. */
  keep(read: () => Promise<Uint8Array>): Promise<void>;
  /** The viewer is gone: the copy may be dropped for room again. */
  release(): void;
}

/** The server said this account may not have the file (any more). */
class AttachmentRefused extends Error {
  override name = "AttachmentRefused";
}
/** Whether `error` says this account may not have the file, not that it could not be had now. */
export const isAttachmentRefused = (error: unknown): boolean => error instanceof AttachmentRefused;

const PDF = "application/pdf";
const SIZE = "X-Onden-Size";
/** The entry that says "this file was refused", beside the copy's: no size, never counted or dropped for room. */
const MARK = "?refused";
const markOf = async (cache: Cache, key: string) => (await cache.match(key + MARK))?.headers.get("ETag") ?? null;

/** The files open on this page: never dropped to make room for another. */
const viewing = new Map<string, number>();
/** Changes of the store run one at a time, so two downloads cannot both count the same free room. */
let changes: Promise<unknown> = Promise.resolve();
// Which files are open belongs to this page; the stored copies are dropped by lib/keptPdfSpace.
/** How many viewers' files are still on their way: the line is theirs until then. A file only being looked at (`viewing`) holds none of it. */
let loading = 0;
/** The download in advance under way; a viewer asking for a file ends it, and so does stopKeepInAdvance. */
let ahead: AbortController | null = null;
registerModuleState({ name: "pdfCopies", scope: "page", clear: () => { ahead?.abort(); ahead = null; loading = 0; viewing.clear(); changes = Promise.resolve(); } });

/** End the download in advance under way, if any: nothing of it is kept, and its caller is told not to go on. */
export function stopKeepInAdvance(): void {
  ahead?.abort("stop");
}
if (typeof window !== "undefined") onWindow(KEPT_PDFS_DROPPED, stopKeepInAdvance);

export async function attachmentContent(url: string): Promise<AttachmentContent> {
  const asIs = { source: url, keep: async () => {}, release: () => {} };
  const file = keptFileOf(url);
  if (!file) return asIs;
  const { mediaId, key } = file;
  ahead?.abort(); // the line is the viewer's
  let cache: Cache;
  let copy: { blob: Blob; etag: string } | null = null;
  let mark: string | null; // as it stood when this reader asked
  try {
    cache = await caches.open(KEPT_PDF_CACHE);
    mark = await markOf(cache, key);
    const kept = await cache.match(key);
    const etag = kept?.headers.get("ETag");
    if (kept && etag) copy = { blob: await kept.blob(), etag };
  } catch {
    return asIs;
  }

  viewing.set(key, (viewing.get(key) ?? 0) + 1);
  loading++;
  let arrived = false;
  /** This reader's file is here (or will not be): the line is free. */
  const done = () => {
    if (arrived) return;
    arrived = true;
    loading--;
  };
  let released = false;
  const release = () => {
    done();
    if (released) return;
    released = true;
    const left = (viewing.get(key) ?? 1) - 1;
    if (left > 0) viewing.set(key, left);
    else viewing.delete(key);
  };
  const ask = askerFor(cache, key, mediaId, release);

  const fromAddress: AttachmentContent = {
    source: url,
    release,
    keep: async (read) => {
      try {
        const bytes = await read();
        const now = await ask(null);
        const etag = now?.headers.get("ETag");
        if (now?.status !== 200 || !etag || !now.headers.get("Content-Type")?.startsWith(PDF)) return;
        if (Number(now.headers.get("Content-Length")) !== bytes.byteLength) return; // not the file the server has now
        await change(() => keep(cache, key, new Blob([bytes as BlobPart], { type: PDF }), etag, mark));
      } catch { /* refused, or the viewer closed before the whole file was here: nothing is kept */ }
      finally { done(); } // after the store: a fetch in advance then finds the copy instead of downloading it again
    },
  };
  if (!copy) return fromAddress;

  const { blob, etag } = copy;
  const kept: AttachmentContent = { source: blob, release, keep: async () => {} };
  let now: Response | null;
  try {
    now = await ask(etag);
  } catch (error) {
    release();
    throw error;
  }
  if (!now || now.status === 304) done(); // the copy is what is shown: nothing is on its way
  if (!now) return kept;
  if (now.status === 304) {
    // Put back at the end of the list: the order of the keys is the order of last viewing.
    void change(() => keep(cache, key, blob, etag, mark));
    return kept;
  }
  // The server has another version: the copy goes, and the new one is kept like a first one.
  if (now.status === 200) await cache.delete(key).catch(() => false);
  return fromAddress;
}

/** Where the copy of this address is kept; null where no copy is kept at all. */
function keptFileOf(url: string): { mediaId: string; key: string } | null {
  const mediaId = pdfIdOf(url);
  const workspaceId = getOpenWorkspaceId();
  if (!mediaId || !workspaceId || !boundAccountId() || hostKind() !== "server" || !globalThis.caches) return null;
  // The account (server and user), the workspace, the file.
  return { mediaId, key: `${keptPdfAccountPrefix(getAccountStorageScope())}${encodeURIComponent(workspaceId)}/${encodeURIComponent(mediaId)}` };
}

/** What the server says about the file now; a refusal is acted on and thrown. Null: it said nothing about access. */
function askerFor(cache: Cache, key: string, mediaId: string, onRefused: () => void = () => {}): (etag: string | null) => Promise<Response | null> {
  const refuse = async (drop: () => Promise<unknown>): Promise<never> => {
    await drop().catch(() => false);
    onRefused();
    throw new AttachmentRefused("this account may not read the file");
  };

  return async (etag: string | null): Promise<Response | null> => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), KEPT_PDF_ASK_MS);
    try {
      const response = await reads.notes.askMedia(mediaId, "HEAD", etag, abort.signal);
      const { status } = response;
      if (status === 401 || status === 409) {
        // The answer to a HEAD carries no reason: asked once more for it.
        const why = await reads.notes.askMedia(mediaId, "GET", null, abort.signal)
          .then(async (said) => said.status === status ? accessRefusalOf(status, new ApiError(status, await readErrorBody(said)).code) : null)
          .catch(() => null);
        if (why) notifyAccessRevoked(why);
        return await refuse(dropKeptPdfs);
      }
      if (status === 403 || status === 404) {
        return await refuse(async () => {
          // The mark first, then the copy (keep() stores, then reads the mark). No room for the mark: every copy goes instead.
          try { await cache.put(key + MARK, new Response(null, { headers: { ETag: randomUUID() } })); } catch { return dropKeptPdfs(); }
          return cache.delete(key);
        });
      }
      return serverMayAnswerLater(status) ? null : response;
    } catch (error) {
      if (error instanceof AttachmentRefused) throw error;
      // Refused before it left the page (another account or server than this page's): not the same as no answer.
      if (error instanceof ApiError) return refuse(dropKeptPdfs);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Fetch and keep the copy of a file before anyone opens it. Same permission, size and clearing rules as a copy of a viewed
 * file, but no other copy is ever dropped for it. "later": a viewer has or took the line, so ask again another time.
 * "stopped": ended by stopKeepInAdvance or by the copies being dropped.
 */
export async function keepInAdvance(url: string): Promise<"settled" | "later" | "stopped"> {
  const file = keptFileOf(url);
  if (!file) return "settled";
  if (loading > 0 || ahead) return "later";
  const { mediaId, key } = file;
  const abort = new AbortController();
  ahead = abort;
  const ended = () => (abort.signal.reason === "stop" ? "stopped" : "later");
  try {
    const cache = await caches.open(KEPT_PDF_CACHE);
    const mark = await markOf(cache, key);
    if (await cache.match(key)) return "settled";
    const ask = askerFor(cache, key, mediaId);
    const before = await ask(null);
    const size = Number(before?.headers.get("Content-Length"));
    if (before?.status !== 200 || !before.headers.get("Content-Type")?.startsWith(PDF) || !size || size > AHEAD_MAX_FILE_BYTES) return "settled";
    if (size > KEPT_PDF_MAX_BYTES - (await keptEntries(cache)).reduce((sum, entry) => sum + entry.size, 0)) return "settled";
    if (abort.signal.aborted) return ended();
    const answer = await reads.notes.askMedia(mediaId, "GET", null, abort.signal);
    if (answer.status !== 200) return "settled";
    const blob = await answer.blob();
    // Asked again with the bytes all here, as for a viewed file: refused or replaced while on its way, nothing is kept.
    const now = await ask(null);
    if (abort.signal.aborted) return ended();
    const etag = now?.headers.get("ETag");
    if (now?.status !== 200 || !etag || Number(now.headers.get("Content-Length")) !== blob.size) return "settled";
    await change(() => keep(cache, key, new Blob([blob], { type: PDF }), etag, mark, { makeRoom: false }));
    return "settled";
  } catch {
    return abort.signal.aborted ? ended() : "settled";
  } finally {
    if (ahead === abort) ahead = null;
  }
}

/** The media id of a PDF of this page's server, or null for any other address. */
function pdfIdOf(url: string): string | null {
  const base = getApiBase();
  const path = (base && url.startsWith(base) ? url.slice(base.length) : url).split("#")[0]!;
  if (!path.startsWith(MEDIA_URL_PREFIX)) return null;
  const id = path.slice(MEDIA_URL_PREFIX.length);
  return isMediaId(id) && id.toLowerCase().endsWith(".pdf") ? id : null;
}

function change(run: () => Promise<void>): Promise<void> {
  const next = changes.then(run).catch(() => {});
  changes = next;
  return next;
}

/** Every copy in the store with its size, the longest unviewed first. */
async function keptEntries(cache: Cache): Promise<{ url: string; size: number }[]> {
  const others: { url: string; size: number }[] = [];
  for (const request of await cache.keys()) {
    if (request.url.endsWith(MARK)) continue;
    const size = Number((await cache.match(request))?.headers.get(SIZE));
    others.push({ url: request.url, size: size || 0 });
  }
  return others;
}

/** Store (or store again, as the last viewed) one copy, dropping the longest unviewed until it fits (unless `makeRoom` is
 *  false). Not kept when it cannot fit. */
async function keep(cache: Cache, key: string, blob: Blob, etag: string, mark: string | null, { makeRoom = true } = {}): Promise<void> {
  await cache.delete(key);
  if (blob.size > KEPT_PDF_MAX_BYTES) return;
  const others = await keptEntries(cache);
  let total = others.reduce((sum, entry) => sum + entry.size, 0);
  const droppable = makeRoom ? others.filter((entry) => !viewing.has(entry.url)) : [];
  const dropOldest = async () => {
    const oldest = droppable.shift();
    if (!oldest) return false;
    await cache.delete(oldest.url);
    total -= oldest.size;
    return true;
  };
  while (total + blob.size > KEPT_PDF_MAX_BYTES) if (!(await dropOldest())) return;
  for (;;) {
    try {
      await cache.put(key, new Response(blob, { headers: { "Content-Type": PDF, ETag: etag, [SIZE]: String(blob.size) } }));
      // Refused to someone since this reader asked: what it got may no longer be theirs to keep.
      if ((await markOf(cache, key)) !== mark) await cache.delete(key);
      return;
    } catch {
      // Out of room on the device: fewer copies, then again.
      if (!(await dropOldest())) return;
    }
  }
}
