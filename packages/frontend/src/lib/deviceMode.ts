// Which of the two programs a device opens at the server's address: the server page at "/", or the browser version that keeps its own copy,
// served beside it at OWN_COPY_PATH (docs/architecture/proposals/device-mode-choice-2026-12-24.md; docs/architecture/browser-app.md §24).
// The choice is one Cache Storage entry, because the server page's Service Worker (public/sw.js) reads it to send each address to its program,
// with a network or without. Both programs share this origin's storage.
import { leaveServerPagesAccountAlone } from "./accountStorage";
import { ApiError, getApiBase } from "./api";
import { inDesktopShell } from "./desktopBridge";
import { documentBaseUrl } from "./documentAccess";
import { releaseProgram } from "./keptProgram";
import { registerModuleState } from "./moduleState";
import { OWN_COPY_PATH, askServerPagesToLetGo, tellServerPages } from "./ownCopyHandoff";
import { leaveFor, readUrlParams } from "./pageUrl";
import { SESSION_KEYS, readSession, removeSession, writeSession } from "./sessionPrefs";
import { localPlatform, serviceWorkerContainer } from "./storagePersist";

/** A device that chose its own copy has a cache of this name. public/sw.js has the same value. */
const OWN_COPY_CHOICE = "onden-own-copy";
/** `/own/?keep=1`: the browser version is setting its copy up and the device has not chosen it yet (browserApp/KeepingCopy.tsx): the choice is
 *  written only once the notes and the program are here. public/sw.js has the same value. */
const KEEP_PARAM = "keep";

/** This load of the page is the one setting the copy up (set by enterOwnCopy). */
let keeping = false;
/** The page's own fetch as it was before the browser version's backend took /api over (lib/browserAppBridge.ts): what reaches the real
 *  server with the server page's sign-in. */
let serverFetch: typeof fetch | null = null;
export const isSettingUpOwnCopy = (): boolean => keeping;
registerModuleState({ name: "deviceMode", scope: "page", clear: () => { keeping = false; serverFetch = null; } });

/** Whether this page is the browser version served beside the server page: what it did not make in this origin's storage may be that page's. */
export function besideServerPage(): boolean {
  const base = documentBaseUrl();
  return base !== undefined && new URL("./", base).pathname === OWN_COPY_PATH;
}

/** Whether this browser chose its own copy. No Cache Storage (an address that is not secure), no choice. */
export const ownCopyChosen = (): Promise<boolean> => Promise.resolve().then(() => caches.has(OWN_COPY_CHOICE)).catch(() => false);

/** The way in, asked before the page registers, opens or writes anything: beside the server page only a device that chose its own copy runs
 *  this program. Any other goes to the server page and is answered false. public/sw.js redirects the same way, but only where it is in charge
 *  of the address: a browser that never opened the server page, or one whose worker for "/own/" is installed, comes here. */
export async function enterOwnCopy(): Promise<boolean> {
  if (!besideServerPage()) return true;
  const chosen = await ownCopyChosen();
  keeping = !chosen && readUrlParams().has(KEEP_PARAM);
  if (keeping) serverFetch = window.fetch.bind(window);
  if (chosen || keeping) {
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

/** Whether this page can offer to keep a copy here: the web page of a server, at the server's own address, which also serves the browser version. */
export async function ownCopyOffered(): Promise<boolean> {
  if (inDesktopShell() || localPlatform() !== "web" || getApiBase() || typeof caches === "undefined") return false;
  try {
    const response = await fetch(`${OWN_COPY_PATH}build.json`, { cache: "no-store" });
    return response.ok && typeof (await response.json() as { build?: unknown }).build === "string";
  } catch { return false; }
}

/** From the server page: open the browser version to set its copy up. Nothing is chosen yet; leaving it there changes nothing. */
export function startOwnCopy(): void {
  leaveFor(`${OWN_COPY_PATH}?${KEEP_PARAM}=1`);
}

/** From the own copy's setup page, once the notes and the program are here: go to the server page, which alone knows what it still holds
 *  and takes the last step (chooseOwnCopy). The mark is this tab's own, so no address can ask for that step. False: it could not be set. */
export function finishOnServerPage(): boolean {
  if (!writeSession(SESSION_KEYS.finishOwnCopy, "1")) return false;
  leaveFor("/");
  return true;
}

/** On the server page: whether this tab came to take the last step. Answers true once. */
export function takeFinishMark(): boolean {
  const marked = readSession(SESSION_KEYS.finishOwnCopy) !== null;
  removeSession(SESSION_KEYS.finishOwnCopy);
  return marked;
}

/** The last step, on the server page: write the choice and open the own copy. Other tabs with the server page open are asked first to stop,
 *  save and send (lib/ownCopyHandoff.ts), then this page does (`stopAndSend`, which also counts what closed tabs left behind): once the
 *  choice is written "/" opens the own copy, and what was still held would never be sent. Answers what is held, and writes nothing, when
 *  something is (`elsewhere`: by another open tab). */
export async function chooseOwnCopy(stopAndSend: () => Promise<number>): Promise<{ held: number; elsewhere: boolean } | undefined> {
  const others = await askServerPagesToLetGo();
  const held = others || await stopAndSend().catch(() => 1);
  if (held > 0) { tellServerPages(false); return { held, elsewhere: others > 0 }; }
  try { await caches.open(OWN_COPY_CHOICE); }
  catch (error) { tellServerPages(false); throw error; }
  tellServerPages(true);
  leaveFor(OWN_COPY_PATH);
  return undefined;
}


/** Confirms on the server, as the person signed in on its page, that this browser may join (the confirmation a phone gives for a computer:
 *  the owner's password again, the request's id and its six digits). Throws the server's refusal. */
export async function admitThisBrowser(request: { qr: string; code: string }, password: string): Promise<void> {
  const send = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await (serverFetch ?? fetch)(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => null) as { error?: string; ticket?: string } | null;
    if (!response.ok) throw new ApiError(response.status, JSON.stringify({ error: answer?.error }));
    return answer;
  };
  const proof = await send("/api/fresh-proof", { purpose: "admit_node", evidence: { kind: "password", password } });
  const id = new URL(request.qr).searchParams.get("pair") ?? "";
  await send(`/api/peer/pair/${encodeURIComponent(id)}/confirm`, { code: request.code }, { "X-Onden-Fresh-Proof": proof?.ticket ?? "" });
}
