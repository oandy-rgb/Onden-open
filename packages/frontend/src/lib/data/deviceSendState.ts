// What this device has not sent to the owner's server yet, on a page that is one of the owner's devices (lib/hostCapabilities.ts
// "deviceSync"; docs/architecture/proposals/local-node-account-mode-2026-12-07.md §5.2, §9). One store, read by the save line
// (browserApp/NodeNotice.tsx) and by every read's status (waitingFacts.ts → readStatus.ts), so the two can never disagree.
//
// Facts, never one for the other:
//   sync      the exchange's state as this device's backend answers GET /api/peer/hub; `sync.unsent` is the backend's count of what it changed
//             that the server does not hold yet (backend services/peerSchedule.ts unsentOf)
//   wroteAt   the last write this page's backend took (noteDeviceWrite, from browserApp/NodeNotice.tsx): an answer asked before it may not count it
//
//   const state = useDeviceSendState();          // null on a page that is not a device
//   if (state && deviceHasUnsent(state)) …       // something is kept here and not on the server yet (or not known yet)
//
// It asks only while something listens and the page is a device: every 5 seconds while something is not sent (the exchange runs about 5 seconds
// after a write), every 30 otherwise, and soon after a write.

import { useSyncExternalStore } from "react";
import { hostCan } from "../hostCapabilities";
import { registerModuleState } from "../moduleState";
import { peerPairing, type HubState, type HubSync } from "./peerPairing";

export type DeviceSendState = {
  /** The exchange's state from the last answer; null before one arrived (nothing is known: treated as not sent). */
  sync: HubSync | null;
  /** When the request of the last answer was sent (ms). */
  askedAt: number | null;
  /** When this page's backend last took a write (ms); null: none since the page opened. */
  wroteAt: number | null;
  /** Since when something has not been sent without a break (ms); null while everything is sent. */
  unsentSince: number | null;
};

const ASK_WHILE_UNSENT_MS = 5_000;
const ASK_OTHERWISE_MS = 30_000;
/** After a write: the backend counts it at once, the exchange about 5 seconds later. */
const ASK_AFTER_WRITE_MS = 500;

const EMPTY: DeviceSendState = { sync: null, askedAt: null, wroteAt: null, unsentSince: null };
let state: DeviceSendState = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let asking = false;
/** A write came while a question was out: its answer may not count it, so the next question goes soon. */
let askAgainSoon = false;

/** Whether something kept on this device is not on the server yet: the backend counts some, a write came after the question of the last
 *  answer, or no answer arrived yet. Pure. */
export function deviceHasUnsent(s: DeviceSendState): boolean {
  if (s.sync === null || s.askedAt === null) return true;
  return s.sync.unsent > 0 || (s.wroteAt !== null && s.wroteAt >= s.askedAt);
}

/** Whether the server answered the last exchanges: anything but "no answer, trying again" (a refusal is an answer). Unknown counts as reachable:
 *  a device writes here whatever the network does, so "offline" is said only once an exchange found no way through. Pure. */
export function deviceReachesServer(s: DeviceSendState): boolean {
  return s.sync?.standing !== "retrying";
}

function set(next: DeviceSendState): void {
  const unsent = deviceHasUnsent(next);
  state = { ...next, unsentSince: unsent ? (state.unsentSince ?? Date.now()) : null };
  for (const listener of [...listeners]) listener();
}

function askLater(ms: number): void {
  clearTimeout(timer);
  if (listeners.size === 0) return;
  timer = setTimeout(() => { void ask(); }, ms);
}

async function ask(): Promise<void> {
  if (asking) return;
  asking = true;
  const askedAt = Date.now();
  try {
    const answer: HubState | null = await peerPairing.hubState();
    if (answer?.state === "joined") set({ ...state, sync: answer.sync, askedAt });
  } catch {
    // no answer from this device's own backend: what was known stays; the next look asks again
  } finally {
    asking = false;
    const soon = askAgainSoon;
    askAgainSoon = false;
    askLater(soon ? ASK_AFTER_WRITE_MS : deviceHasUnsent(state) ? ASK_WHILE_UNSENT_MS : ASK_OTHERWISE_MS);
  }
}

/** This page's backend took a write (browserApp/NodeNotice.tsx hears them from lib/browserAppBridge.ts onPageWrite). */
export function noteDeviceWrite(): void {
  set({ ...state, wroteAt: Date.now() });
  if (asking) askAgainSoon = true;
  else askLater(ASK_AFTER_WRITE_MS);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) void ask();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearTimeout(timer);
  };
}
const noSubscribe = () => () => {};
const current = () => state;
const none = () => null;

/** What this device has not sent yet; null on a page that is not one of the owner's devices (its kind never changes: lib/hostCapabilities.ts). */
export function useDeviceSendState(): DeviceSendState | null {
  const device = hostCan("deviceSync");
  return useSyncExternalStore(device ? subscribe : noSubscribe, device ? current : none, none);
}

// The page keeps it as long as it lives; a test starts with nothing known.
registerModuleState({ name: "deviceSendState", scope: "page", clear: () => { clearTimeout(timer); listeners.clear(); asking = false; askAgainSoon = false; state = EMPTY; } });
