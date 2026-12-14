// The own-node transport's switch, in a file of its own so that services/dutyNode.ts can read it: the outbox's drain loads dutyNode.ts
// (services/outbox.ts stillOnDuty), and dutyNode.ts reading the switch from peerAdmission.ts, which reaches the outbox again through
// receivedDerivation.ts, tied 30 services into one import cycle (test/importCycles.test.ts). peerAdmission.ts re-exports it for every other caller.
import { config } from "../config.js";

/** Whether the own-node transport is switched on (ONDEN_PEER_TRANSPORT=1). Read at every request: while it is off no /api/peer route answers (routes/peer.ts),
 *  no device credential is resolved and no path is public (app.ts), so nothing of services/peerAdmission.ts can be reached.
 *    if (!peerTransportOn()) return c.notFound(); */
export function peerTransportOn(): boolean {
  return config.is("ONDEN_PEER_TRANSPORT", "1");
}
