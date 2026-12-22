// Whether this device gets lock-screen reminders: the status every surface
// reads. A leaf, so the boot JS can ask it without the code that turns them on
// (lib/webPush), which only changes it.

import { useSyncExternalStore } from "react";
import { registerModuleState } from "./moduleState";

/** Why turning it on did not work, in terms the person can act on. */
export type PushProblem =
  | "blocked"   // notifications are blocked for this site
  | "brave"     // Brave ships with Google's push service off
  | "install"   // iPhone / iPad: only an app added to the Home Screen can get push
  | "failed";   // anything else: try again

type PushStatus = {
  /** The server offers it and this browser can do it (or could, once installed). */
  available: boolean;
  /** This browser holds a subscription the server was told about. */
  subscribed: boolean;
  busy: boolean;
  problem: PushProblem | null;
};

let status: PushStatus = { available: false, subscribed: false, busy: false, problem: null };
const listeners = new Set<() => void>();
export function setPushStatus(next: Partial<PushStatus>): void {
  status = { ...status, ...next };
  for (const l of listeners) l();
}

export const getPushStatus = (): PushStatus => status;
export function subscribePushStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const usePushStatus = (): PushStatus => useSyncExternalStore(subscribePushStatus, getPushStatus, getPushStatus);

/** Tests: back to the start. */
export function resetPushStatusForTests(): void {
  status = { available: false, subscribed: false, busy: false, problem: null };
  listeners.clear();
}
registerModuleState({ name: "pushStatus", scope: "page", clear: resetPushStatusForTests });
