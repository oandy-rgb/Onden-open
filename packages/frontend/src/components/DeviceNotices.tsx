import { Suspense, useEffect } from "react";
import { addToast, useAppSelector } from "../lib/appStore";
import type { LocalCopyState } from "../lib/localCopyState";
import { useToasts } from "../hooks/useToasts";
import { useProtocolBlock } from "../lib/protocolGate";
import { useNewVersionAvailable } from "../lib/newVersion";
import { useLocalCopyUnavailable } from "../lib/localCopyStatus";
import { useT } from "../lib/i18n";
import { lazyWithReload, takeReloadNotice } from "../lib/lazyWithReload";
import { useUnseenChanges } from "../hooks/useUnseenChanges";
import { useTopModalLayer } from "./ui";
import OptionalPartBoundary from "./OptionalPartBoundary";

// The notices themselves (their wording, the reload and retry buttons, 「這次更新」) load
// when one is due: most sessions never show any, so none of it is in the boot JS. Not on this device (offline before
// the warm-up fetched it), they are left out rather than taking the workspace down with them.
const DeviceNoticesShown = lazyWithReload(() => import("./DeviceNoticesShown"));

/** What DeviceNotices decided: which notices are due. */
export type DeviceNoticeState = {
  localCopy: LocalCopyState;
  newVersion: boolean;
  serverOld: boolean;
  copyUnsaved: boolean;
  deviceNotice: boolean;
  showWhatsNew: boolean;
};

/** What is different about THIS device rather than the workspace: the offline
 *  copy is being replaced or is missing, or a newer version is out; and, once
 *  the new version is here, what changed in it (「這次更新」). One short
 *  line each, no ids or details. Saving is never blocked by these. */
export default function DeviceNotices() {
  const t = useT();
  const localCopy = useAppSelector((s) => s.localCopy);
  const newVersion = useNewVersionAvailable();
  const serverOld = useProtocolBlock() === "server_old";
  const copyUnsaved = useLocalCopyUnavailable();
  const { unseen, markAllSeen } = useUnseenChanges();
  const dialogOpen = useTopModalLayer() !== null;
  const { toasts } = useToasts();

  // The page reloaded while some notes' unsent text sat in recovery: say where.
  useEffect(() => {
    const kept = takeReloadNotice();
    if (kept > 0) addToast(t("{n} note(s) had changes that weren't saved. They are in the recovery panel.", { n: kept }), "info");
  }, [t]);

  // "keptByNode": the backend on this device keeps the notes; nothing is missing, so nothing to say.
  const deviceNotice = (localCopy !== "ok" && localCopy !== "keptByNode") || newVersion || serverOld || copyUnsaved;
  // One notice at a time: 「這次更新」 is the least urgent, so it waits for the device
  // notices and toasts, and for a dialog / sheet / palette to close. It is NOT in the top
  // layer: whatever is open paints over it.
  const showWhatsNew = unseen.length > 0 && !deviceNotice && !dialogOpen && toasts.length === 0;
  if (!deviceNotice && !showWhatsNew) return null;
  const state: DeviceNoticeState = { localCopy, newVersion, serverOld, copyUnsaved, deviceNotice, showWhatsNew };
  return (
    <OptionalPartBoundary part="device-notices">
      <Suspense fallback={null}><DeviceNoticesShown state={state} unseen={unseen} markAllSeen={markAllSeen} /></Suspense>
    </OptionalPartBoundary>
  );
}
