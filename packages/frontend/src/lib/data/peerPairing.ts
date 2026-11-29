// The owner's own devices joining each other (backend routes/peer.ts, docs/architecture/proposals/own-node-transport-2026-11-22.md §3, §5). Online only,
// never queued: pairing is a short conversation with the server that runs out in 10 minutes, and each step is decided there.
//
//   on the server's page (the owner's phone, after scanning the QR code)
//     const request = await peerPairing.readRequest(requestId)          // null: this server has no such thing (the feature is off)
//     await peerPairing.confirm(requestId, typedDigits, ticket)         // ticket: ReconfirmDialog purpose "admit_node"
//   on the desktop app (its join screen)
//     const state = await peerPairing.hubState()                         // null: nothing to show here (not the desktop app, or the feature is off)
//     await peerPairing.startPairing(hubUrl, name); await peerPairing.collect(); await peerPairing.join()

import { api, ApiError } from "../api";

export type PairingRequest = { name: string; kind: "desktop" | "browser" | "server"; expiresInSeconds: number };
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
  hubState: (): Promise<HubState | null> => api<HubState>("/api/peer/hub").catch((error: unknown) => { if (isAbsent(error)) return null; throw error; }),
  startPairing: (hubUrl: string, name: string): Promise<HubState> => post("/api/peer/hub/pair", { hubUrl, name }),
  /** Ask the server once whether the phone confirmed; the screen calls this every 2 seconds while it shows the QR code. */
  collect: (): Promise<HubState> => post("/api/peer/hub/collect"),
  /** Take the server's notes into this empty computer. Answers when every note is in (or throws: nothing was kept, try again). */
  join: (): Promise<{ pages: number; rows: number }> => post("/api/peer/hub/join"),
  cancel: (): Promise<unknown> => post("/api/peer/hub/cancel"),
};
