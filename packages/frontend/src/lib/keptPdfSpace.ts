// Where the PDFs a person has viewed are kept on this device (lib/pdfCopies.ts fills it), and the ways to give that room back.
// Apart from the module that fills it because the callers are on the boot path and in the database worker: no imports here.
// Everything in this store is a copy of a file the server still has, so dropping it loses nothing.

/** The Cache Storage cache of the copies. public/sw.js drops it too (share inbox); keep the names in sync. */
export const KEPT_PDF_CACHE = "onden-pdf-v1";

/** How the keys of an account's copies begin (lib/accountStorage scope: server and user). Never requested over the network. */
export function keptPdfAccountPrefix(accountScope: string): string {
  return `https://onden.invalid/pdf/${encodeURIComponent(accountScope)}/`;
}

/** The event sent on this page (or worker) when the copies are about to be dropped: a download that would add one ends.
 *  An event, so this module needs no import and keeps no list of listeners. */
export const KEPT_PDFS_DROPPED = "onden:kept-pdfs-dropped";

/** Drop every copy: the session ended, the account may not read the workspace, or something else needs the room. The entries are
 *  deleted one by one first: Chromium frees no room for a deleted cache while anything still holds a handle to it. Then the cache,
 *  so that a store still under way cannot bring one back: it writes through a handle that no longer is the stored cache.
 *  True when there was a store to drop. public/sw.js does the same; keep them in step. */
export async function dropKeptPdfs(): Promise<boolean> {
  globalThis.dispatchEvent?.(new Event(KEPT_PDFS_DROPPED));
  try {
    if (!(await globalThis.caches?.has(KEPT_PDF_CACHE))) return false;
    try {
      const cache = await caches.open(KEPT_PDF_CACHE);
      await Promise.all((await cache.keys()).map((request) => cache.delete(request)));
    } catch { /* the cache goes all the same */ }
    return await caches.delete(KEPT_PDF_CACHE);
  } catch { return false; }
}

/** The page was bound to an account: when anything of another account (or server) is kept, every copy goes. */
export async function dropOtherAccountsPdfs(accountScope: string): Promise<void> {
  try {
    const keys = await (await caches.open(KEPT_PDF_CACHE)).keys();
    if (keys.every((request) => request.url.startsWith(keptPdfAccountPrefix(accountScope)))) return;
  } catch { /* cannot tell whose they are */ }
  await dropKeptPdfs();
}

/** A write of something that exists nowhere else: when the device is out of room, the copies go and it is tried once more. */
export async function writeWithRoomFromKeptPdfs<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { name?: string } | null)?.name !== "QuotaExceededError" || !(await dropKeptPdfs())) throw error;
    return write();
  }
}
