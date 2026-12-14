// The save line of the browser version when it is one of the owner's devices (lib/hostCapabilities.ts "localNode"): the notes
// are kept by the backend in this browser and reach the owner's server through the exchange (backend browser/peerNode.ts,
// services/peerSchedule.ts). Two facts, never one for the other (docs/architecture/proposals/local-node-account-mode-2026-12-07.md §5):
//   kept here      the worker's own save state (the same one the trial reads): a write counts once this device's backend committed it,
//                  and only where the browser promised to keep this site's storage (hostCan("keepsSavesHere"); otherwise the line
//                  never says 「已存在這台」);
//   sent out       what this device has not sent (lib/data deviceSendState: the backend's count, GET /api/peer/hub `sync.unsent`, and the
//                  writes this page's backend took since that answer was asked, which this component passes on from lib/browserAppBridge.ts).
// The same store gives every read its status (lib/data/waitingFacts.ts), so the line and the screens agree.

import { useEffect, useState } from "react";
import type { BridgeSaveState } from "@onden/markdown";
import { noteDeviceWrite, useDeviceSendState } from "../lib/data";
import { nodeLine } from "./nodeLine";
import { openSettings } from "../lib/settingsRequest";
import { setLocalOnlyStatus } from "../lib/localOnlyStatus";
import { onPageWrite } from "../lib/browserAppBridge";
import { hostCan } from "../lib/hostCapabilities";
import type { WorkerClient } from "../lib/browserAppWorker";

export default function NodeNotice({ client }: { client: WorkerClient }) {
  const [save, setSave] = useState<BridgeSaveState | null>(client.lastSaveState());
  const send = useDeviceSendState();

  useEffect(() => client.onSaveState(setSave), [client]);
  // a write this page's backend took: heard from the page's own writes, not from the worker's save state, which the exchange's own
  // bookkeeping moves too
  useEffect(() => onPageWrite(noteDeviceWrite), []);

  const line = send ? nodeLine(save, send, hostCan("keepsSavesHere")) : null;
  const label = line?.label ?? null;
  const trouble = line?.trouble ?? null;
  useEffect(() => {
    if (label !== null) setLocalOnlyStatus({ label, trouble, open: () => openSettings("data"), signsInWithoutPassword: true });
  }, [label, trouble]);
  useEffect(() => () => setLocalOnlyStatus(null), []);
  return null;
}
