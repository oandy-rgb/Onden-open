// P0 durability. Onden's offline mirror + pending-write queue live in IndexedDB
// (the sql.js snapshot via idbSave). By default that storage is "best-effort" —
// the browser may EVICT it under storage pressure, which would silently destroy
// the only durable copy of an offline edit. navigator.storage.persist() asks the
// browser to mark this origin's storage as persistent (exempt from eviction).
//
// Best-effort + idempotent: granted silently on installed PWAs / high engagement,
// may be denied elsewhere (we don't nag). Safe to call once at boot.
//
// The Capacitor shell installs its bridge before the page runs. All storage notices use the same runtime signal.
export function localPlatform(): string {
  const bridge = (globalThis as { Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean } }).Capacitor;
  return bridge?.getPlatform?.() ?? (bridge?.isNativePlatform?.() ? "native" : "web");
}

/** Who decides whether this page's saved data survives the device running low on space. */
type StorageKeeper =
  /** A web browser: navigator.storage.persist() asks it, and it may agree. */
  | "browser"
  /** Onden's Android app, whose pages run in the system WebView. Asking never works there (the WebView answers
   *  every persist() with "no": its permission manager does not implement the request), and its quota manager
   *  can still clear the notes when the device runs low on space. The sources and the plan to keep the notes in
   *  the app's own files: docs/architecture/proposals/local-app-durable-storage-2026-12-02.md. */
  | "android-webview";

function thisPageStorageKeeper(): StorageKeeper {
  return localPlatform() === "android" ? "android-webview" : "browser";
}

/** Resolves to whether the browser keeps this site's storage (true), refused (false) or cannot say (null). */
export async function requestPersistentStorage(): Promise<boolean | null> {
  try {
    const s = typeof navigator !== "undefined" ? navigator.storage : undefined;
    // Never granted here (see StorageKeeper): asking would only pretend there is a choice.
    if (thisPageStorageKeeper() === "android-webview") return false;
    if (!s?.persist) return null;
    const already = s.persisted ? await s.persisted() : false;
    if (already) return true;
    const granted = await s.persist();
    // Quota visibility (telemetry only): helps diagnose "near full" before a write
    // fails. Cheap, no UI — just a console line for the self-host operator.
    if (s.estimate) {
      const { usage = 0, quota = 0 } = await s.estimate();
      const pct = quota ? Math.round((usage / quota) * 100) : 0;
      console.info(`[storage] persistent=${granted} usage=${Math.round(usage / 1e6)}MB/${Math.round(quota / 1e6)}MB (${pct}%)`);
    }
    return granted;
  } catch { /* best effort — never block boot */ }
  return null;
}

export type StorageStatus = {
  /** Who decides; "android-webview" cannot be asked, so screens offer no button to ask. */
  keeper: StorageKeeper;
  /** true = the browser promised not to clear this site's data under pressure; null = this browser cannot say. */
  persistent: boolean | null;
  usedBytes: number | null;
  quotaBytes: number | null;
};

/** What a screen shows before storageStatus() answers: who decides is already known, the rest is not. */
export function storageNotYetKnown(): StorageStatus {
  const keeper = thisPageStorageKeeper();
  return { keeper, persistent: keeper === "android-webview" ? false : null, usedBytes: null, quotaBytes: null };
}

/** What the browser says about this site's storage right now (no prompt). */
export async function storageStatus(): Promise<StorageStatus> {
  const s = typeof navigator !== "undefined" ? navigator.storage : undefined;
  try {
    const persistent = s?.persisted ? await s.persisted() : null;
    const estimate = s?.estimate ? await s.estimate() : null;
    const keeper = thisPageStorageKeeper();
    return { keeper, persistent: keeper === "android-webview" ? false : persistent, usedBytes: estimate?.usage ?? null, quotaBytes: estimate?.quota ?? null };
  } catch {
    return storageNotYetKnown();
  }
}

/** The page's service-worker channel (registration readiness, controller, messages from the worker);
 *  undefined where service workers do not exist (insecure origin, tests). */
export function serviceWorkerContainer(): ServiceWorkerContainer | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
}

/** A temporary session (lib/temporaryStorage.ts) must not reach the origin's private file system, where an ordinary session of
 *  the same browser keeps its notes: this page finds none (`navigator.storage.getDirectory` is absent). */
export function withdrawOriginFileSystem(): void {
  const s = typeof navigator !== "undefined" ? navigator.storage : undefined;
  if (!s) return;
  try { Object.defineProperty(s, "getDirectory", { configurable: true, value: undefined }); } catch { /* not replaceable */ }
}
