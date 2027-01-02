// What the save line of one of the owner's devices says (browserApp/NodeNotice.tsx), from the worker's save state and what this device has
// not sent (lib/data deviceSendState). Pure; kept apart from the component so the words can be checked without a worker.

import type { BridgeSaveState } from "@onden/markdown";
import { deviceHasUnsent, writeErrors, type DeviceSendState } from "../lib/data";
import { t, tn } from "../lib/i18n";
import { hubSyncSentence } from "../lib/peerStatus";

type NodeLine = { label: string; trouble: string | null; sent: boolean };

/** What the line says, and whether a commit here counts as kept (`keptHere`: lib/hostCapabilities.ts hostCan("keepsSavesHere"),
 *  the browser promised to keep this site's storage; owner 2026-12-13). Without that promise the line never says 「已存在這台」:
 *  what is not sent yet is at risk, and says so as trouble. Pure.
 *    nodeLine(save, { sync: { standing: "synced", unsent: 3, … }, … }, true)   // { label: "已存在這台，還有 3 項修改沒送到伺服器與其他裝置。", sent: false } */
export function nodeLine(save: BridgeSaveState | null, send: DeviceSendState, keptHere: boolean, now: number = Date.now()): NodeLine {
  if (save?.store === "none" || save?.failed) {
    return { label: t("Saving on this device"), trouble: t("Your latest changes could not be saved in this browser (it may be full). They are not on your server yet either."), sent: false };
  }
  const { sync } = send;
  // the backend's count; a write after the question of the last answer is one more until the next answer counts it
  const counted = sync?.unsent ?? 0;
  const notSent = !keptHere
    ? counted > 0
      ? tn("In this browser, which has not promised to keep it: 1 change not yet sent to your server and other devices.", "In this browser, which has not promised to keep it: {n} changes not yet sent to your server and other devices.", counted)
      : writeErrors.notKeptMessage()
    : counted > 0
      ? tn("Kept on this device, 1 change not yet sent to your server and other devices.", "Kept on this device, {n} changes not yet sent to your server and other devices.", counted)
      : t("Kept on this device, not yet sent to your server and other devices.");
  // without the promise what is not sent may be cleared by the browser: always trouble
  const unsent = (trouble: string | null): NodeLine => ({ label: notSent, trouble: keptHere ? trouble : trouble ?? notSent, sent: false });
  if (!sync) return unsent(null);
  // the server cannot be reached and nothing waits to be counted: what is written stays here (only where the browser promised to keep it)
  if (sync.standing === "retrying" && sync.refusal === "peer_unreachable" && keptHere && counted === 0) return unsent(t("Can't reach your server. What you write is kept on this device."));
  if (sync.standing === "retrying" || sync.standing === "stopped" || sync.standing === "waiting") return unsent(`${notSent} ${hubSyncSentence(sync, now)}`);
  if (sync.standing === "never" || deviceHasUnsent(send) || save?.unsaved) return unsent(null);
  const sent = keptHere ? t("Kept on this device and sent to your server.") : t("Sent to your server; this browser has not promised to keep its own copy.");
  return { label: `${sent} ${hubSyncSentence(sync, now)}`, trouble: null, sent: true };
}
