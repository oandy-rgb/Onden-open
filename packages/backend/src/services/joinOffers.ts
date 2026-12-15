// Who offers "add this device" here: the hosts that can fill this database from another device's notes say so once, when they start. While a host
// offers a join and the database is still empty, nothing is made on its own (services/stampedJoin.ts, the head of that file, says why and who reads it).
// Kept apart from the join service on purpose: a host only says that it offers, and reaches nothing of the join itself.
//
//   offerJoinHere(peerTransportOn)       // routes/peer.ts, where the desktop's join screen is mounted (offered while the switch is on)
//   offerJoinHere(() => true)            // browser/worker.ts, a page opened to take a file from another device
//   if (joinOfferedHere()) …             // asked at each readiness answer, and by bootstrap (no example notes where a join is offered)

const offers: (() => boolean)[] = [];

/** A host that offers a join here says so once; `offered` is asked each time (a switch read at every request). */
export function offerJoinHere(offered: () => boolean): void {
  offers.push(offered);
}

/** Whether any host here offers a join now. */
export function joinOfferedHere(): boolean {
  return offers.some((offered) => offered());
}
