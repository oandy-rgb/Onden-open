// The owner's own devices joining each other (backend routes/peer.ts, docs/architecture/proposals/own-node-transport-2026-11-22.md §3, §5). Online only,
// never queued: pairing is a short conversation with the server that runs out in 10 minutes, and each step is decided there.
//
//   on the server's page (the owner's phone, after scanning the QR code)
//     const request = await peerPairing.readRequest(requestId)          // null: this server has no such thing (the feature is off)
//     await peerPairing.confirm(requestId, typedDigits, ticket)         // ticket: ReconfirmDialog purpose "admit_node"
//   on the desktop app (its join screen)
//     const state = await peerPairing.hubState()                         // null: nothing to show here (not the desktop app, or the feature is off)
//     await peerPairing.startPairing(hubUrl, name); await peerPairing.collect(); await peerPairing.join()
//     const report = await peerPairing.syncNow()                         // one exchange with the server (「現在同步」); the schedule runs the same by itself
//     await peerPairing.startRebuilt(hubUrl, name)                      // route A of §3.6, after the warning was confirmed: pair as joined with a rebuilt server
//     await peerPairing.leave()                                          // route B and joining again: keep this computer's notes, clear it at the next start
//     const list = await peerPairing.differences()                       // after joining again: the notes that differ from before; difference(id), putBack(id, now), finishDifferences()
//     await peerPairing.moveDuty(true)                                   // run the jobs with outside effects here (false: back on the server)
//   on both, where the jobs with outside effects run: const duty = await peerPairing.duty()
//   on the server's page, Settings › My devices (the owner)
//     const devices = await peerPairing.listDevices()                    // null: this server has no such list (the feature is off)
//     await peerPairing.renameDevice(id, name); await peerPairing.removeDevice(id)

import { useEffect, useSyncExternalStore } from "react";
import type { PeerDevice, PeerDuty, PeerHubSync } from "@onden/markdown/contract";
import { api, ApiError } from "../api";
import { inDesktopShell } from "../desktopBridge";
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
export type Duty = PeerDuty;
/** A note whose text before this computer was cleared differs from what it holds now: `changed`, or `missing` (not here now). `id` is only a handle. */
export type Difference = { id: string; title: string; kind: "changed" | "missing" };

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
  /** One exchange with the server now (「現在同步」). Answers what it did (`done`), or the step and the refusal's code, which only picks a sentence. */
  syncNow: (): Promise<{ done: boolean; code?: string }> => post("/api/peer/hub/exchange"),
  /** Route A of §3.6: pair as joined with a server the owner rebuilt from this computer's file. `understood` is the warning's tick box; the server refuses
   *  without it (`peer_rebuild_unconfirmed`). */
  startRebuilt: (hubUrl: string, name: string): Promise<HubState> => post("/api/peer/hub/pair", { hubUrl, name, rebuilt: true, understood: true }),
  /** Keep this computer's notes and clear it at its next start, to join again (route B of §3.6, §3.5). Nothing is cleared until Onden opens again. */
  leave: (): Promise<{ reopen: true; keptNotes: number }> => post("/api/peer/hub/leave"),
  /** After joining again: the notes that differ from before the clearing; null when there is no list to look through. */
  differences: (): Promise<{ keptAt: string; notes: Difference[] } | null> => api<{ differences: { keptAt: string; notes: Difference[] } | null }>("/api/peer/hub/differences").then((a) => a.differences),
  /** Both texts of one note on the list (`now`: null when the note is not on this computer). */
  difference: (id: string): Promise<{ title: string; kept: string; now: string | null }> => api(`/api/peer/hub/differences/${encodeURIComponent(id)}`),
  /** 「放回這一份」: write the kept text, made against `shownNow`, the text the page showed as now (a later edit is not overwritten: a conflict is refused). */
  putBack: (id: string, shownNow: string | null): Promise<{ id: string }> => post(`/api/peer/hub/differences/${encodeURIComponent(id)}/put-back`, { shownNow }),
  finishDifferences: (): Promise<{ done: true }> => post("/api/peer/hub/differences/done"),
  /** Where the jobs with outside effects run; null when this server has no such answer (the feature is off). */
  duty: (): Promise<Duty | null> => api<Duty>("/api/peer/duty").catch((error: unknown) => { if (isAbsent(error)) return null; throw error; }),
  moveDuty: (here: boolean): Promise<Duty> => post("/api/peer/hub/duty", { here }),
  /** On the server: run the jobs with outside effects here again, whatever a computer last said (one that still holds them takes them back at its next sync). */
  /** 「改回這台伺服器跑」 from the device that holds them (`deviceId`, the handle dutyState gave; never shown). */
  takeDutyBack: (deviceId: string): Promise<Duty> => post(`/api/peer/devices/${encodeURIComponent(deviceId)}/duty-back`),
  /** The owner's devices on this server; null when this server has no such list (the feature is off). */
  listDevices: (): Promise<MyDevice[] | null> => api<{ devices: MyDevice[] }>("/api/peer/devices").then(
    (answer) => { noteDevicesList(true); return answer.devices; },
    (error: unknown) => { if (isAbsent(error)) { noteDevicesList(false); return null; } throw error; }),
  renameDevice: (id: string, name: string): Promise<{ name: string }> =>
    api(`/api/peer/devices/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  /** Remove a device: nothing it sends is taken any more; to sync again it joins again from the start. Removing one that is gone already answers the same. */
  removeDevice: (id: string): Promise<{ removed: true }> => api(`/api/peer/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// Whether the server under this page has a screen of the owner's devices: the desktop's join screen (backend routes/peer.ts mounts it only on a desktop's backend
// with the switch on), or the server's list of devices (any server with the switch on). Unknown until the route answers once; unknown counts as "no", so with
// the switch off nothing of it shows, in the settings search either. Only a page where the screen can be asks: the join screen in the desktop shell
// (lib/desktopBridge.ts inDesktopShell), the list anywhere else (a desktop has no devices of its own to list).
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
const joinScreen = routeProbe(() => peerPairing.hubState(), inDesktopShell);
const devicesList = routeProbe(() => peerPairing.listDevices(), () => !inDesktopShell());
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
