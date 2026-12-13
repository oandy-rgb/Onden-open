// The owner's own devices joining each other (backend routes/peer.ts, docs/architecture/proposals/own-node-transport-2026-11-22.md §3, §5). Online only,
// never queued: pairing is a short conversation with the server that runs out in 10 minutes, and each step is decided there.
//
//   on the server's page (the owner's phone, after scanning the QR code)
//     const request = await peerPairing.readRequest(requestId)          // null: this server has no such thing (the feature is off)
//     await peerPairing.confirm(requestId, typedDigits, ticket)         // ticket: ReconfirmDialog purpose "admit_node"
//   on the desktop app or the browser version (its join screen; the browser version's backend is in this page's worker)
//     const state = await peerPairing.hubState()                         // null: nothing to show here (not a device, or the feature is off)
//     await peerPairing.startPairing(hubUrl, name); await peerPairing.collect(); await peerPairing.join()
//     const report = await peerPairing.syncNow()                         // one exchange with the server (「現在同步」); the schedule runs the same by itself
//   the ways back once syncing stopped, the notes that differ after joining again, and where the jobs run: lib/data/peerWaysBack.ts (out of the boot JS)
//   on the server's page, Settings › My devices (the owner)
//     const devices = await peerPairing.listDevices()                    // null: this server has no such list (the feature is off)
//     await peerPairing.renameDevice(id, name); await peerPairing.removeDevice(id)
//   on one of the owner's devices, Settings › My devices (the list is the server's; removing needs the owner's password of the server)
//     const devices = await peerPairing.hubDevices(); await peerPairing.removeHubDevice(id, typedPassword)

import { useEffect, useSyncExternalStore } from "react";
import type { PeerDevice, PeerHubSync } from "@onden/markdown/contract";
import { api, ApiError } from "../api";
import { inDesktopShell } from "../desktopBridge";
import { hostKind } from "../hostCapabilities";
import { serverTruth } from "./serverTruthLoad";
import { registerModuleState } from "../moduleState";

/** `rebuilt`: the device is the one this server was built from (route A of §3.6): it is added as joined and takes no notes. */
export type PairingRequest = { name: string; kind: "desktop" | "browser" | "server"; madeSecondsAgo: number; expiresInSeconds: number; rebuilt?: boolean };
export type HubState =
  | { state: "none" }
  | { state: "pairing"; hubUrl: string; qr: string; code: string; expiresInSeconds: number; rebuilt?: boolean }
  | { state: "added"; hubUrl: string }
  | { state: "joined"; hubUrl: string; sync: HubSync };
/** What this computer last saw of its exchanges with the server, and one device on the server's list (the shapes both ends share). */
export type HubSync = PeerHubSync;
export type MyDevice = PeerDevice;

/** The answer of a route that does not exist on this server (no error code: the plain 404 of a path that is not there). */
export const isAbsent = (error: unknown) => error instanceof ApiError && error.status === 404 && !error.code;
export const post = <T>(path: string, body: unknown = {}, headers: Record<string, string> = {}) => api<T>(path, { method: "POST", headers, body: JSON.stringify(body) });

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
  /** One exchange with the server now (「現在同步」). Answers what it did (`done`), or the step and the refusal's code, which only picks a sentence. */
  syncNow: (): Promise<{ done: boolean; code?: string }> => post("/api/peer/hub/exchange"),
  /** The owner's devices on this server; null when this server has no such list (the feature is off). */
  listDevices: (): Promise<MyDevice[] | null> => api<{ devices: MyDevice[] }>("/api/peer/devices").then(
    (answer) => { noteDevicesList(true); return answer.devices; },
    (error: unknown) => { if (isAbsent(error)) { noteDevicesList(false); return null; } throw error; }),
  renameDevice: (id: string, name: string): Promise<{ name: string }> =>
    api(`/api/peer/devices/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  /** On one of the owner's devices: the owner's devices as its server lists them (asked by this device's backend with its credential). */
  hubDevices: (): Promise<MyDevice[]> => api<{ devices: MyDevice[] }>("/api/peer/hub/devices").then((answer) => answer.devices),
  /** On one of the owner's devices: remove one of the owner's devices on their server. `password` is the owner's password of that server, which this device's
   *  backend forwards once and keeps nowhere; a wrong one removes nothing (ApiError `fresh_proof_wrong_password`). */
  removeHubDevice: (id: string, password: string): Promise<{ removed: true }> => post(`/api/peer/hub/devices/${encodeURIComponent(id)}/remove`, { password }),
  /** Remove a device: nothing it sends is taken any more; to sync again it joins again from the start. Removing one that is gone already answers the same. */
  removeDevice: (id: string): Promise<{ removed: true }> => api(`/api/peer/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// Whether the server under this page has a screen of the owner's devices: a device's join screen (backend routes/peer.ts mounts it only on a desktop's backend
// or the browser version's worker, with the switch on), or the server's list of devices (any server with the switch on). Unknown until the route answers once;
// unknown counts as "no", so with the switch off nothing of it shows, in the settings search either. Only a page where the screen can be asks: the join screen
// in the desktop shell (lib/desktopBridge.ts inDesktopShell) or the browser version (lib/hostCapabilities.ts: any kind but "server"), the list anywhere else (a device
// has no devices of its own to list).
type RouteProbe = { note(here: boolean): void; forget(): void; here(): boolean; use(asks: boolean): boolean };
function routeProbe(ask: () => Promise<unknown>, asksHere: () => boolean): RouteProbe {
  let known: boolean | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const here = () => known === true;
  return {
    note: (next) => { if (known === next) return; known = next; for (const listener of listeners) listener(); },
    forget: () => { known = null; },
    here,
    use: (asks) => {
      // `asks`: only a viewer the row is for asks (the rows are the owner's); a call that throws before it returns a promise counts as no answer
      useEffect(() => { if (asks && known === null && asksHere()) void Promise.resolve().then(ask).catch(() => undefined); }, [asks]);
      return useSyncExternalStore(subscribe, here, () => false);
    },
  };
}
/** Whether this page's backend is one of the owner's devices, never a server: the desktop app, or the browser version (its backend in this page's worker). */
const onDevicePage = (): boolean => inDesktopShell() || hostKind() !== "server";
const joinScreen = routeProbe(() => peerPairing.hubState(), onDevicePage);
const devicesList = routeProbe(() => peerPairing.listDevices(), () => !onDevicePage());
// what this page's server answered: it holds for the page (the server under it does not change); a test starts from nothing
registerModuleState({ name: "peerPairing.routeProbes", scope: "page", clear: () => { joinScreen.forget(); devicesList.forget(); } });
function noteJoinScreen(here: boolean): void { joinScreen.note(here); }
function noteDevicesList(here: boolean): void { devicesList.note(here); }

/** Whether this page's server has the join screen, as last answered; false while nobody has asked. The settings row's `show` reads it. */
export const joinScreenHere = (): boolean => joinScreen.here();
/** Whether this page's server has the list of the owner's devices, as last answered; false while nobody has asked. */
export const devicesListHere = (): boolean => devicesList.here();

/** joinScreenHere for a screen that lists the row: in the desktop shell, asks the backend once per page when nobody has yet, and renders again when the answer
 *  comes; elsewhere asks nothing.
 *    useJoinScreenHere(isOwner);   // settings/SettingsModal.tsx: the row's `show` then reads joinScreenHere(); only the owner asks */
export function useJoinScreenHere(asks: boolean): boolean {
  return joinScreen.use(asks);
}
/** devicesListHere for a screen that lists the row: outside the desktop shell, asks the server once per page (the owner's list), and renders again when the
 *  answer comes.
 *    useDevicesListHere(isOwner);  // settings/SettingsModal.tsx: the row's `show` then reads devicesListHere(); only the owner asks */
export function useDevicesListHere(asks: boolean): boolean {
  return devicesList.use(asks);
}
