// The page's account, established once before mounting workspace code: the
// one record of who this page works for. It keys the local copies, and every
// request names it (X-Onden-Expected-User, lib/api.ts) so work queued here is
// never replayed as another account. It is neither a credential nor an
// authorization. Displays read the session through useAccountSession
// (lib/accountSession.ts), which shows only this account.
import { pageOrigin } from "./pageUrl";
import { hostHubUrl } from "./hostCapabilities";
import { dropKeptPdfs, dropOtherAccountsPdfs } from "./keptPdfSpace";

let storageScope: string | undefined;

/** Bind the authenticated server/user pair once. A different pair needs a new
 * page lifetime, so delayed work cannot be redirected into another account. */
export function bindAccountStorage(userId: string, serverUrl: string): boolean {
  if (!userId) return false;
  const scope = JSON.stringify([accountServer(serverUrl), userId]);
  if (storageScope === undefined) {
    storageScope = scope;
    claimLegacyNativeStore(scope);
    void dropOtherAccountsPdfs(scope);
    if (hostHubUrl() !== null) carryOverPageKeys(JSON.stringify([canonicalServer(serverUrl), userId]), scope);
  }
  return storageScope === scope;
}

/** The server an account belongs to. On a page that is one of the owner's devices (lib/hostCapabilities.ts "localNode") every request goes to
 *  the backend in this browser, whose address is the same for every account; the account is the owner's server's, so that server's address
 *  keys it: the same person on the same server is the same storage, another server or person another one (local-node-account-mode §6.2). */
function accountServer(serverUrl: string): string {
  return canonicalServer(hostHubUrl() ?? serverUrl);
}

/** A browser that was the trial (or a device page of an older build) kept this person's things in this page's own storage under the page's
 *  address (preferences, open attribute conflicts: everything keyed by accountStorageKey in localStorage). Once it is a device they are keyed by
 *  the server's address: copied over the first time, a key already there is never overwritten, and the old ones stay (a later trial page of
 *  this browser reads them as before). What is kept elsewhere (the folder chosen for backups, in IndexedDB) is not carried: a device keeps no
 *  folder copy of its own yet, and chooses it again once it does. */
function carryOverPageKeys(fromScope: string, toScope: string): void {
  if (fromScope === toScope) return;
  try {
    const suffix = `:account-v1:${fromScope}`;
    // the keys first, then the copies: adding keys while walking them may reorder what localStorage.key(i) answers
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.endsWith(suffix)) keys.push(key);
    }
    for (const key of keys) {
      const moved = `${key.slice(0, -suffix.length)}:account-v1:${toScope}`;
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(moved) === null) localStorage.setItem(moved, value);
    }
  } catch { /* storage unavailable: nothing to carry */ }
}

/** The account this page is bound to (null before the boundary binds it). */
export function boundAccountId(): string | null {
  return storageScope === undefined ? null : (JSON.parse(storageScope) as [string, string])[1];
}

/** Callers must wait for authentication, on the web and in the native app
 * alike. No account ever falls back to an unowned legacy store; the native
 * one is adopted only as described at claimLegacyNativeStore. */
export function getAccountStorageScope(): string {
  if (storageScope === undefined) throw new Error("Sign in before opening local account data");
  return storageScope;
}

export function accountStorageKey(key: string): string {
  return `${key}:account-v1:${getAccountStorageScope()}`;
}

// The native app used to keep one unscoped store (local database + account
// preferences) for whatever server Settings pointed at. Its queued writes
// belong to the server they were made against, which is the server saved
// when this build first starts: stampLegacyNativeStore records it once, before
// anything can change the setting. The first account that signs in to THAT
// server adopts the store (claimLegacyNativeStore); on any other server it
// stays quarantined, unopened, under its old key, and is never replayed.
const LEGACY_NATIVE_KEY = "onden.legacyNativeStore";
type LegacyNativeStore = { server: string; claimedBy?: string };

function readLegacyNativeStore(): LegacyNativeStore | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LEGACY_NATIVE_KEY) ?? "null") as LegacyNativeStore | null;
    return saved && typeof saved.server === "string" ? saved : null;
  } catch { return null; }
}

/** Native boot (bootApp): remember which server the old unscoped store was
 *  made against. Written once; a later server change never moves it. */
export function stampLegacyNativeStore(serverUrl: string): void {
  if (import.meta.env.VITE_NATIVE !== "true" || readLegacyNativeStore()) return;
  try { localStorage.setItem(LEGACY_NATIVE_KEY, JSON.stringify({ server: canonicalServer(serverUrl) })); }
  catch { /* storage unavailable: the old store stays quarantined */ }
}

function claimLegacyNativeStore(scope: string): void {
  const legacy = readLegacyNativeStore();
  if (!legacy || legacy.claimedBy !== undefined || legacy.server !== JSON.parse(scope)[0]) return;
  try { localStorage.setItem(LEGACY_NATIVE_KEY, JSON.stringify({ ...legacy, claimedBy: scope })); }
  catch { /* not claimed: the old store stays quarantined */ }
}

/** Whether this page's account owns the old unscoped native store: it moves
 *  the unscoped database and preferences onto its own keys once. */
export function adoptsLegacyNativeStore(): boolean {
  return storageScope !== undefined && readLegacyNativeStore()?.claimedBy === storageScope;
}

function canonicalServer(serverUrl: string): string {
  const server = new URL(serverUrl || "/", pageOrigin());
  return server.origin + server.pathname.replace(/\/+$/, "");
}

/** Changing the server preference cannot redirect an already open queue. */
export function matchesAccountStorageServer(serverUrl: string): boolean {
  return storageScope === undefined || JSON.parse(storageScope)[0] === accountServer(serverUrl);
}

// GAP-20: offline cold start. The last account the server VERIFIED on this
// device, per server, so a reload without a connection can open that account's
// local copy instead of stopping at "Unable to check your sign-in status".
// Never set from local data alone; cleared by sign-out and by a 401 (the server
// says there is no session). Queued writes still carry X-Onden-Expected-User,
// so if a different account signs in later the server refuses them (401
// account_changed) and they are never replayed as that account.
const VERIFIED_ACCOUNT_KEY = "onden_verified_account";

// Beside the server page (lib/deviceMode.ts) the record is that page's. The browser version there that has not joined the server is its own
// trial person: writing that one would make the server page open it offline, and reading the server page's would bind this page to an account
// its backend does not sign in.
let besideServer = false;
/** The way in says so, before anything is mounted. */
export function leaveServerPagesAccountAlone(): void { besideServer = true; }
const recordIsTheServerPages = () => besideServer && hostHubUrl() === null;

export function rememberVerifiedAccount(userId: string, serverUrl: string): void {
  if (!userId || recordIsTheServerPages()) return;
  try { localStorage.setItem(VERIFIED_ACCOUNT_KEY, JSON.stringify({ server: accountServer(serverUrl), userId })); }
  catch { /* storage unavailable: offline start stays locked */ }
}

/** The PDFs kept for viewing (lib/keptPdfSpace) go with it (not beside the server page); a caller that reloads the page right after awaits that. */
export function forgetVerifiedAccount(): Promise<boolean> {
  try { if (!recordIsTheServerPages()) localStorage.removeItem(VERIFIED_ACCOUNT_KEY); } catch { /* nothing stored */ }
  // beside the server page the kept PDFs are that page's too: they stay
  return besideServer ? Promise.resolve(true) : dropKeptPdfs();
}

/** The account last verified against this server, or null. */
export function verifiedAccountFor(serverUrl: string): string | null {
  if (recordIsTheServerPages()) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(VERIFIED_ACCOUNT_KEY) ?? "null") as { server?: string; userId?: string } | null;
    return saved?.userId && saved.server === accountServer(serverUrl) ? saved.userId : null;
  } catch { return null; }
}

// Signing out on one of the owner's devices (lib/hostCapabilities.ts "localNode"): the backend in this browser signs its one person in by itself, and
// its notes are one of the copies, not a cache, so signing out neither deletes them nor ends anything the backend holds (local-node-account-mode §6.2
// point 5). What it does: the page stays signed out — the shell shows that the notes are still here and offers to sign in again — until the person
// signs in. Kept per server; cleared by signing in.
const DEVICE_SIGNED_OUT_KEY = "onden.deviceSignedOut";

/** lib/signOut.ts on a device page, before it reloads. */
export function markDeviceSignedOut(): void {
  const hub = hostHubUrl();
  if (hub === null) return;
  try { localStorage.setItem(DEVICE_SIGNED_OUT_KEY, canonicalServer(hub)); } catch { /* storage unavailable: the page signs in again by itself */ }
}

/** Whether the person signed out of this device page (browserApp/BrowserAppShell.tsx, once the page's kind is declared). */
export function deviceSignedOut(): boolean {
  const hub = hostHubUrl();
  if (hub === null) return false;
  try { return localStorage.getItem(DEVICE_SIGNED_OUT_KEY) === canonicalServer(hub); } catch { return false; }
}

/** The person signs in again on the shell's screen. */
export function forgetDeviceSignedOut(): void {
  try { localStorage.removeItem(DEVICE_SIGNED_OUT_KEY); } catch { /* nothing stored */ }
}
