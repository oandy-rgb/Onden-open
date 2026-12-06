import { useEffect, useState } from "react";
import { readWithDeadline } from "../../lib/api";
import { scheduleOfflineWarmup } from "../../lib/offlineWarmup";

/** Load the workspace's heavy lazy chunks up front, so the first mode switch
 *  is instant; true once they have loaded or failed (they retry on use). A
 *  download that never ends gets the read deadline (readWithDeadline) and then
 *  counts as failed, the same way. */
export function useWorkspaceChunks() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const unmounted = new AbortController();
    void readWithDeadline(() => Promise.all([
      import("../KnowledgeWorkspace"),
      import("../BoardController"),
      import("../OverviewEditorHost"),
      import("../NodeInspector"),
    ]), unmounted.signal).catch(() => undefined).then(() => { if (!unmounted.signal.aborted) setReady(true); });
    return () => unmounted.abort();
  }, []);
  return ready;
}

/** Once the workspace is up and checked, fetch the other main screens' code on
 *  idle so the service worker can keep them for offline use (lib/offlineWarmup). */
export function useOfflineWarmup(settled: boolean) {
  useEffect(() => {
    if (settled) scheduleOfflineWarmup();
  }, [settled]);
}
