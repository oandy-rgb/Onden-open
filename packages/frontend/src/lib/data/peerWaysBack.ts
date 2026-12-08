// The desktop's ways back once its syncing with the owner's server stopped, the notes that differ after it joined again, and where the jobs with outside
// effects run (backend routes/peer.ts; docs/architecture/proposals/own-node-transport-2026-11-22.md §2.13, §3.5, §3.6). Only the settings screens that show
// them import this file (settings/HubWayBack.tsx, settings/MyDevicesSetting.tsx), so it is not in the boot JS; the rest of the pairing calls are in
// peerPairing.ts. Online only, never queued, like those.
//   await peerWaysBack.leave(); const list = await peerWaysBack.differences(); await peerWaysBack.putBack(id, shownNow)
//   const duty = await peerWaysBack.duty(); await peerWaysBack.moveDuty(true)

import type { PeerDuty } from "@onden/markdown/contract";
import { api } from "../api";
import { isAbsent, post, type HubState } from "./peerPairing";

export type Duty = PeerDuty;
/** A note whose text before this computer was cleared differs from what it holds now: `changed`, or `missing` (not here now). `id` is only a handle. */
export type Difference = { id: string; title: string; kind: "changed" | "missing" };

export const peerWaysBack = {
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
  /** 「改回這台伺服器跑」 from the device that holds them (`deviceId`, the handle dutyState gave; never shown). */
  takeDutyBack: (deviceId: string): Promise<Duty> => post(`/api/peer/devices/${encodeURIComponent(deviceId)}/duty-back`),
};
