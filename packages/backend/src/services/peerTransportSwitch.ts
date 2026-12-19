// The own-node transport's switch, in a file of its own so that services/dutyNode.ts can read it: the outbox's drain loads dutyNode.ts
// (services/outbox.ts stillOnDuty), and dutyNode.ts reading the switch from peerAdmission.ts, which reaches the outbox again through
// receivedDerivation.ts, tied 30 services into one import cycle (test/importCycles.test.ts). peerAdmission.ts re-exports it for every other caller.
import { config } from "../config.js";

/** The values of ONDEN_PEER_TRANSPORT that switch the transport off (compared after trimming and lower-casing). Anything else, including unset and empty, is on.
 *  Owner's decision of 2026-12-19: device-to-device sync is on by default on the server, in the desktop app and in the browser version, and an explicit off value is the
 *  only way to turn it off. Other readers cannot import this file and mirror it, each with a comment pointing here: packages/desktop/src/backendProcess.mjs,
 *  scripts/build-browser.mjs (which bakes the variable into the browser worker, where browser/env.ts hands it to this function), scripts/peer-test-centre.sh,
 *  compose.yaml (passes it through unchanged). Looser than config.is (exact match) on purpose: this switch defaults ON, so a stray " OFF" or "Off" in a .env
 *  file must still turn it off rather than silently leave public routes open. */
const PEER_TRANSPORT_OFF_VALUES: readonly string[] = ["0", "off"];
/** The one value code writes when it switches the transport off (a trial session in the browser version, a test of the off behaviour). */
export const PEER_TRANSPORT_OFF = "0";

/** Whether the own-node transport is switched on: ON unless ONDEN_PEER_TRANSPORT is explicitly "0" or "off" (unset and empty mean on). Read at every request: while it is off
 *  no /api/peer route answers (routes/peer.ts), no device credential is resolved and no path is public (app.ts), so nothing of services/peerAdmission.ts can be reached.
 *    if (!peerTransportOn()) return c.notFound(); */
export function peerTransportOn(): boolean {
  const raw = config.str("ONDEN_PEER_TRANSPORT")?.trim().toLowerCase();
  return !(raw !== undefined && PEER_TRANSPORT_OFF_VALUES.includes(raw));
}
