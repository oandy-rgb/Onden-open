import { onAppResume } from "./appResume";

/** Aborted once this page is frozen for good (endTabLocks). */
const frozen = new AbortController();

/** This page goes into the back/forward cache and is opened anew if it comes back (lib/data/pageLeave.ts): it lets go of every
 *  lock `withTabLock` holds, withdraws the ones it waits for and asks for none after. A frozen page would keep a lock, or be
 *  given one, and the next page would wait on it; a browser that sees that throws the frozen page out of its cache. */
export function endTabLocks(): void { frozen.abort(); }
export function tabLocksEnded(): boolean { return frozen.signal.aborted; }
/** Calls `then` when the page's locks end, at once where they have already: for a lock held by `holdLockUntilReleased`, which endTabLocks
 *  leaves alone so that its holder can finish writing first. Returns the undo. */
export function onTabLocksEnded(then: () => void): () => void {
  if (frozen.signal.aborted) then();
  else frozen.signal.addEventListener("abort", then, { once: true });
  return () => frozen.signal.removeEventListener("abort", then);
}

/** Run `operation` while holding the named cross-tab lock (Web Locks), so two tabs never run it at once.
 *  Where the browser has no Web Locks the operation just runs: one tab at a time is then the best we can do.
 *  Never answers once the page is frozen (endTabLocks): the operation was cut short, as in a closed page. */
export async function withTabLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) return await operation();
  const { signal } = frozen;
  const never = new Promise<never>(() => {});
  if (signal.aborted) return never;
  let letGo = () => {};
  const cut = new Promise<void>((resolve) => { letGo = resolve; });
  signal.addEventListener("abort", letGo);
  let result: { value: T } | undefined;
  try {
    await navigator.locks.request(name, { signal }, () => Promise.race([operation().then((value) => { result = { value }; }), cut]));
  } catch (error) {
    if (signal.aborted) return never;
    throw error;
  } finally { signal.removeEventListener("abort", letGo); }
  return result && !signal.aborted ? result.value : never;
}

/** Whether this browser has Web Locks, the one way `holdTabLock` can keep a second tab out. */
export function canHoldTabLock(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

/** Take the named lock and keep it until the returned release is called or the page dies (the browser app: two tabs
 *  would write one saved copy). When another tab has it — or the page this tab just left, which lets go a moment
 *  late — `whileWaiting` is called once and the promise resolves when that one lets go: closing the other tab opens
 *  this one. Resolves null when `signal` aborts first (or the browser refuses the request). Where the browser has no
 *  Web Locks it resolves at once. */
export async function holdTabLock(name: string, { whileWaiting, signal }: { whileWaiting: () => void; signal: AbortSignal }): Promise<(() => void) | null> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) return () => {};
  const now = await requestHold(name, { ifAvailable: true });
  if (now || signal.aborted) return now;
  whileWaiting();
  return await requestHold(name, { signal });
}

/** One lock request whose hold lasts until the returned release; null when it was not granted (ifAvailable) or failed. */
function requestHold(name: string, options: LockOptions): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    void navigator.locks.request(name, options, (lock) => {
      if (!lock) { resolve(null); return undefined; }
      return new Promise<void>((release) => resolve(release));
    }).catch(() => resolve(null));
  });
}

/** Ask the browser to keep the screen on while something long runs (a file being made or taken in); a phone that sleeps pauses the page.
 *  Best effort: a browser without the API, or one that refuses (low battery), just goes on without it. Returns the release.
 *  The browser drops the hold when the page is hidden, so it is asked for again when the page comes back. */
export function keepScreenAwake(): () => void {
  const wakeLock = typeof navigator !== "undefined" ? (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock : undefined;
  if (!wakeLock) return () => {};
  let held: { release(): Promise<void> } | null = null;
  let stopped = false;
  const take = () => { void wakeLock.request("screen").then((lock) => { if (stopped) void lock.release().catch(() => {}); else held = lock; }, () => {}); };
  take();
  const stopWatching = onAppResume(() => { if (!held) take(); }, ["visible"]);
  return () => {
    stopped = true;
    stopWatching();
    void held?.release().catch(() => {});
    held = null;
  };
}

/** Take the named lock and keep it until the returned release is called (or the page dies, which releases every lock
 *  it held). Resolves once the lock is held, or with a no-op once `signal` calls off a request still waiting. Where the
 *  browser has no Web Locks it resolves at once with a no-op. */
export function holdLockUntilReleased(name: string, signal?: AbortSignal): Promise<() => void> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) return Promise.resolve(() => {});
  return requestHold(name, signal ? { signal } : {}).then((release) => release ?? (() => {}));
}

/** The names of the locks some live page of this origin holds now, among those starting with `prefix`. Empty where the
 *  browser has no Web Locks (or cannot say). */
export async function heldLockNames(prefix: string): Promise<Set<string>> {
  if (typeof navigator === "undefined" || !navigator.locks?.query) return new Set();
  try {
    const { held } = await navigator.locks.query();
    return new Set((held ?? []).map((lock) => lock.name ?? "").filter((name) => name.startsWith(prefix)));
  } catch { return new Set(); }
}

/** Resolves when the named lock is free (its holder released it or died). */
export function whenLockFree(name: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) return Promise.resolve();
  return navigator.locks.request(name, async () => {}).then(() => {}, () => {});
}
