import { serviceWorkerContainer } from "./storagePersist";
/** Ask the service worker (public/sw.js) to keep the code and fonts this page
 *  has loaded so far. Files fetched before the worker controlled the page never
 *  went through its fetch handler, so on a first visit this is what lets the
 *  app reload offline. The page calls it after registering the worker
 *  (pages/index.astro) and again when the workspace chunk has arrived: that
 *  chunk is loaded after sign-in, which can be before or after the worker takes
 *  over. `ran`: this build runs here, so the worker may make a newer page
 *  waiting for that the offline shell; the promise then resolves once the
 *  worker has done so. Best-effort and idempotent (the worker skips what it
 *  already holds). */
export function rememberLoadedFiles({ ran = false }: { ran?: boolean } = {}): Promise<void> {
  const worker = serviceWorkerContainer();
  if (!worker) return Promise.resolve();
  return worker.ready
    .then((reg) => {
      const urls = performance.getEntriesByType("resource").map((e) => e.name);
      const message = { type: "remember", urls, ran };
      if (!ran || !reg.active) { reg.active?.postMessage(message); return; }
      const { port1, port2 } = new MessageChannel();
      const answered = new Promise<void>((resolve) => { port1.onmessage = () => { port1.close(); resolve(); }; });
      reg.active.postMessage(message, [port2]);
      return answered;
    })
    .catch(() => {});
}

/** True when a newer page waits beside the offline shell (PENDING_SHELL in public/sw.js, keep the names in sync). */
export async function newerShellWaiting(): Promise<boolean> {
  if (!serviceWorkerContainer()) return false;
  try { return !!(await globalThis.caches?.match("/?pending-shell")); } catch { return false; }
}
