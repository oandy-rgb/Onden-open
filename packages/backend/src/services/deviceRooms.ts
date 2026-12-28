// Live editing on one of the owner's devices: whose rooms its page may be in. A device never opens a room of its own, whatever is switched on: its page is in
// the server's room (modules/collab/hubForward.ts) or in none. A leaf: peerJoin.ts records here what the server said.
//
//   if (deviceKind() !== null) …            // no room of this computer
//   features: { realtime_collab: roomsOffered() }
import { collabEnabled, peerCollabEnabled } from "./collabFlag.js";
import { deviceKind } from "./deviceKind.js";
import { peerTransportOn } from "./peerAdmission.js";

/** Whether the server last said its rooms are open to this device; null: not asked yet. In memory: asked again with every exchange. */
let serverSaid: boolean | null = null;

export function noteServerRooms(open: boolean): void { serverSaid = open; }
export const serverRoomsAsked = () => serverSaid !== null;

/** This device's own switch: the desktop app has one (ONDEN_REALTIME_COLLAB and ONDEN_PEER_COLLAB, off unless set); the browser version, which nobody
 *  can hand a setting, follows the server. */
export function deviceRoomsAllowed(): boolean {
  if (!peerTransportOn()) return false;
  return deviceKind() === "browser" || (deviceKind() === "desktop" && peerCollabEnabled());
}

/** What bootstrap says: on a server its own switch, on a device the server's word under the device's switch. */
export function roomsOffered(): boolean {
  return deviceKind() === null ? collabEnabled() : deviceRoomsAllowed() && serverSaid === true;
}
