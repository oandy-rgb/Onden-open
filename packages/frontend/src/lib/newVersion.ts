// "A newer version of the app is out": the one switch behind the 「有新版，重新載入」 notice (components/DeviceNotices)
// and the boot watchdog (components/BootWatchdog). Its own tiny store, not part of lib/appStore: the sign-in page
// loads the watchdog before the workspace and must not pull the whole app store with it
// (test/signInBundle.test.tsx). Set by lib/buildVersion; only ever turned on, a reload clears it.
import { useSyncExternalStore } from "react";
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

export function useNewVersionAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => available);
}
