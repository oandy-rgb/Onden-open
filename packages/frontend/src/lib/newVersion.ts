// "A newer version of the app is out": the one switch behind the 「有新版，重新載入」 notice (components/DeviceNotices)
// and the boot watchdog (components/BootWatchdog). Its own tiny store, not part of lib/appStore: the sign-in page
// loads the watchdog before the workspace and must not pull the whole app store with it
// (test/signInBundle.test.tsx). A server build mismatch, a refused client version or a missing build file
// turns it on. A later network failure can coexist with this notice; it is never proof of connectivity.
import { useSyncExternalStore } from "react";
import { currentProtocolBlock, useProtocolBlock } from "./protocolGate";
import { registerModuleState } from "./moduleState";

let available = false;
const listeners = new Set<() => void>();
// Lives until the page reloads (lib/moduleState "page"): a newer build stays newer whatever the account or workspace.
registerModuleState({ name: "newVersion", scope: "page", clear: () => { available = false; } });

export function setNewVersionAvailable(next: boolean): void {
  if (available === next) return;
  available = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A different build need not be newer. An older server needs an update on its side. */
export function pageNeedsUpdate(block = currentProtocolBlock()): boolean {
  return block === "page_old" || (block === null && available);
}

export function useNewVersionAvailable(): boolean {
  const block = useProtocolBlock();
  return useSyncExternalStore(subscribe, () => pageNeedsUpdate(block), () => false);
}

const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload CSS|is not a valid JavaScript MIME type|module script.*MIME type|ChunkLoadError|Loading (CSS )?chunk .* failed/i;

/** A failed dynamic import / chunk preload (Chrome, Firefox, Safari wording). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  return typeof message === "string" && CHUNK_ERROR.test(message);
}
