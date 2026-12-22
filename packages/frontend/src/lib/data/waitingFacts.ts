// Where a read's "not confirmed yet" facts come from (readStatus.ts readStatusOf), in one place for every read: the callers ask
// this hook and never which kind of page they are on (docs/architecture/proposals/local-node-account-mode-2026-12-07.md §9).
//   a page with a server        the writes still in this page's queue or on their way (syncStatus.ts), and the browser's connection
//   one of the owner's devices  the same writes on their way, plus what this device keeps and has not sent to the server
//                               (deviceSendState.ts): it is not known which values those changes touch, so it holds every value
//                               back ("pending") until it is sent; "offline" while the exchanges find no way to the server
//
//   const { online, waiting, waitingEverywhere, everywhereSince } = useWaitingFacts();
//   readStatusOf({ loaded, online, waiting, waitingEverywhere, refused, affects })

import { useMemo } from "react";
import { useAppSelector } from "../appStore";
import { connectionForRead } from "../browserNetwork";
import { deviceHasUnsent, deviceReachesServer, useDeviceSendState } from "./deviceSendState";
import { usePendingWriteList, type UnconfirmedWrite } from "./syncStatus";

type WaitingFacts = {
  online: boolean;
  waiting: readonly UnconfirmedWrite[];
  /** Something not confirmed whose targets are not known: every value counts as touched by it. */
  waitingEverywhere: boolean;
  /** Since when `waitingEverywhere` has held (ms); null while it does not. */
  everywhereSince: number | null;
};

export function useWaitingFacts(): WaitingFacts {
  const browserOnline = useAppSelector(state => connectionForRead(state) !== "offline");
  const waiting = usePendingWriteList();
  const device = useDeviceSendState();
  return useMemo(() => {
    if (device === null) return { online: browserOnline, waiting, waitingEverywhere: false, everywhereSince: null };
    const everywhere = deviceHasUnsent(device);
    return { online: deviceReachesServer(device), waiting, waitingEverywhere: everywhere, everywhereSince: everywhere ? device.unsentSince : null };
  }, [browserOnline, waiting, device]);
}
