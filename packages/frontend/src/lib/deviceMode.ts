// Which of the two programs a device opens at the server's address: the server page at "/", or the browser version that keeps its own copy,
// served beside it at OWN_COPY_PATH (docs/architecture/proposals/device-mode-choice-2026-12-24.md; docs/architecture/browser-app.md §24).
// The choice is one Cache Storage entry, because the server page's Service Worker (public/sw.js) reads it to send each address to its program,
// with a network or without. Both programs share this origin's storage.
import { leaveServerPagesAccountAlone } from "./accountStorage";
import { documentBaseUrl } from "./documentAccess";
import { releaseProgram } from "./keptProgram";
import { leaveFor, readUrlParams } from "./pageUrl";
import { serviceWorkerContainer } from "./storagePersist";

/** Where the server serves the browser version (packages/frontend/docker/Dockerfile). public/sw.js has the same value. */
const OWN_COPY_PATH = "/own/";
/** A device that chose its own copy has a cache of this name. public/sw.js has the same value. */
const OWN_COPY_CHOICE = "onden-own-copy";

/** Whether this page is the browser version served beside the server page: what it did not make in this origin's storage may be that page's. */
export function besideServerPage(): boolean {
  const base = documentBaseUrl();
  return base !== undefined && new URL("./", base).pathname === OWN_COPY_PATH;
}

/** The way in, asked before the page registers, opens or writes anything: beside the server page only a device that chose its own copy runs
 *  this program. Any other goes to the server page and is answered false. public/sw.js redirects the same way, but only where it is in charge
 *  of the address: a browser that never opened the server page, or one whose worker for "/own/" is installed, comes here. */
export async function enterOwnCopy(): Promise<boolean> {
  if (!besideServerPage()) return true;
  // No Cache Storage (an address that is not secure), no choice.
  const chosen = await Promise.resolve().then(() => caches.has(OWN_COPY_CHOICE)).catch(() => false);
  if (chosen) {
    leaveServerPagesAccountAlone();
    return true;
  }
  const query = readUrlParams().toString();
  leaveFor(new URL(query ? `/?${query}` : "/", documentBaseUrl()).href);
  return false;
}

/** Go to the server page at `address` for good. Beside it, the choice and the program kept for the own copy go first: without that,
 *  public/sw.js would send "/" straight back here. The notes' copy is not touched. */
export async function goToServerPage(address: string): Promise<void> {
  if (besideServerPage()) await forgetOwnCopyProgram().catch(() => undefined);
  leaveFor(address);
}

async function forgetOwnCopyProgram(): Promise<void> {
  await caches.delete(OWN_COPY_CHOICE);
  await releaseProgram();
  const scope = new URL("./", documentBaseUrl()).href;
  const registration = await serviceWorkerContainer()?.getRegistration(scope);
  // getRegistration answers the server page's own (scope "/") when ours is not there: that one stays.
  if (registration?.scope === scope) await registration.unregister();
}
