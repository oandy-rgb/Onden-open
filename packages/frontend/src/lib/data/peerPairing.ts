// The owner's own devices joining each other (backend routes/peer.ts, docs/architecture/proposals/own-node-transport-2026-11-22.md §3, §5). Online only,
// never queued: pairing is a short conversation with the server that runs out in 10 minutes, and each step is decided there.
//
//   on the server's page (the owner's phone, after scanning the QR code)
//     const request = await peerPairing.readRequest(requestId)          // null: this server has no such thing (the feature is off)
//     await peerPairing.confirm(requestId, typedDigits, ticket)         // ticket: ReconfirmDialog purpose "admit_node"
//   on the desktop app (its join screen)
//     const state = await peerPairing.hubState()                         // null: nothing to show here (not the desktop app, or the feature is off)
//     await peerPairing.startPairing(hubUrl, name); await peerPairing.collect(); await peerPairing.join()

import { useEffect, useSyncExternalStore } from "react";
import { api, ApiError } from "../api";
import { inDesktopShell } from "../desktopBridge";
import { serverTruth } from "./serverTruthLoad";

export type PairingRequest = { name: string; kind: "desktop" | "browser" | "server"; madeSecondsAgo: number; expiresInSeconds: number };
export type HubState =
  | { state: "none" }
  | { state: "pairing"; hubUrl: string; qr: string; code: string; expiresInSeconds: number }
  | { state: "added"; hubUrl: string }
  | { state: "joined"; hubUrl: string };

/** The answer of a route that does not exist on this server (no error code: the plain 404 of a path that is not there). */
const isAbsent = (error: unknown) => error instanceof ApiError && error.status === 404 && !error.code;
const post = <T>(path: string, body: unknown = {}, headers: Record<string, string> = {}) => api<T>(path, { method: "POST", headers, body: JSON.stringify(body) });

export const peerPairing = {
  /** What a request to add a device says, for the owner's confirmation; null when this server has no such route (nothing to show). Throws an
   *  ApiError with a plain message otherwise (the request ran out: `peer_request_unknown`). */
  readRequest: (requestId: string): Promise<PairingRequest | null> =>
    api<PairingRequest>(`/api/peer/pair/${encodeURIComponent(requestId)}`).catch((error: unknown) => { if (isAbsent(error)) return null; throw error; }),
  /** Admit the device: `code` is the six digits the owner typed off the device's screen, `ticket` a fresh confirmation for "admit_node". */
  confirm: (requestId: string, code: string, ticket: string): Promise<{ name: string }> =>
    post(`/api/peer/pair/${encodeURIComponent(requestId)}/confirm`, { code }, { "X-Onden-Fresh-Proof": ticket }),
  /** This computer's link to a server; null when there is nothing to show here (not the desktop app, or the feature is off). */
  hubState: (): Promise<HubState | null> => api<HubState>("/api/peer/hub").then(
    (state) => { noteJoinScreen(true); return state; },
    (error: unknown) => { if (isAbsent(error)) { noteJoinScreen(false); return null; } throw error; }),
  startPairing: (hubUrl: string, name: string): Promise<HubState> => post("/api/peer/hub/pair", { hubUrl, name }),
  /** Ask the server once whether the phone confirmed; the screen calls this every 2 seconds while it shows the QR code. */
  collect: (): Promise<HubState> => post("/api/peer/hub/collect"),
  /** Take the server's notes into this empty computer. Answers when every note is in. Throws only when the server did not
   *  take the join (an ApiError; nothing was kept, try again): once it answered, the join stands, whatever this page could
   *  record of it. */
  join: async (): Promise<{ pages: number; rows: number }> => {
    const done = await post<{ pages: number; rows: number }>("/api/peer/hub/join");
    // The database under this page was swapped for the server's snapshot: the old log's positions mean nothing in it.
    // databaseReplaced never throws; the lazy module may fail to load, and then the next sync pass finds the old positions
    // as a going back and starts over there (the person is told once; nothing is lost).
    await serverTruth().then((truth) => truth.databaseReplaced(), () => undefined);
    return done;
  },
  cancel: (): Promise<unknown> => post("/api/peer/hub/cancel"),
};

// Whether the server under this page has the desktop's join screen (backend routes/peer.ts mounts it only on a desktop's backend with the switch on). Unknown
// until hubState answers once; unknown counts as "no", so with the switch off nothing of it shows, in the settings search either. Only a page in the desktop
// shell asks (lib/desktopBridge.ts inDesktopShell): anywhere else there is no join screen, so a server's page sends nothing.
let joinScreen: boolean | null = null;
const joinScreenListeners = new Set<() => void>();
function noteJoinScreen(here: boolean): void {
  if (joinScreen === here) return;
  joinScreen = here;
  for (const listener of joinScreenListeners) listener();
}
const subscribeJoinScreen = (listener: () => void) => { joinScreenListeners.add(listener); return () => { joinScreenListeners.delete(listener); }; };

/** Whether this page's server has the join screen, as last answered; false while nobody has asked. The settings row's `show` reads it. */
export const joinScreenHere = (): boolean => joinScreen === true;

/** joinScreenHere for a screen that lists the row: in the desktop shell, asks the backend once per page when nobody has yet, and renders again when the answer
 *  comes; elsewhere asks nothing.
 *    useJoinScreenHere();   // settings/SettingsModal.tsx: the row's `show` then reads joinScreenHere() */
export function useJoinScreenHere(): boolean {
  useEffect(() => { if (joinScreen === null && inDesktopShell()) void peerPairing.hubState().catch(() => undefined); }, []);
  return useSyncExternalStore(subscribeJoinScreen, joinScreenHere, () => false);
}
