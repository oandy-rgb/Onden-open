// What the owner's screens say of their devices' syncing (docs/architecture/proposals/own-node-transport-2026-11-22.md §5.1): one plain sentence per state.
// The refusal code the server keeps is only the key that picks the sentence; it is never shown, and neither is an id or a time in milliseconds
// (decisions/ui-no-technical-details.md). A code this file does not know reads as the general "stopped" sentence.
//
//   peerFailureText(error, unreachable)  what a device screen says when a call failed: the refusal's code picks the words, never the server's own `detail`
//                                        (a developer's sentence, which ApiError.message would show on an English page); `unreachable` when nothing answered
//   hubSyncSentence(state.sync)          the desktop's own line in Settings › My devices (backend services/peerSchedule.ts hubSyncOf)
//   deviceSentence(device)               one device on the server's list (backend services/peerAdmission.ts listMyDevices)
//   hubTrouble(sync)                     which way back the desktop's screen offers when its syncing stopped for good (§3.5, §3.6): join again, or for a
//                                        restored server also rebuild it from this computer; null when nothing but waiting or 「現在同步」 helps
import { ApiError } from "./api";
import type { HubSync } from "./data";
import type { PeerDevice } from "@onden/markdown/contract";
import { hostKind } from "./hostCapabilities";
import { t } from "./i18n";
import { displayTitle } from "./noteLabel";
import { agoLabel, compactWhenLabel, fromNowLabel } from "./timeLabels";
import { isRemovalRefusal } from "./peerRemoval";
import { serverErrorMessage } from "./serverErrors";

/** Refusals that say "your server was restored from a backup" (§5.1 伺服器還原過). */
const RESTORED: readonly string[] = ["peer_hub_changed", "peer_hub_restored"];
/** Refusals that say "this computer has to join again" (§5.1 需要重新加入). */
const JOIN_AGAIN: readonly string[] = ["bundle_gap", "peer_assumption_full_resend"];
/** This computer was put back from a backup that kept its old identity (backend services/peerExchange.ts assertIdRenewed): the way back is joining again too. */
const DEVICE_ID_KEPT = "peer_device_id_kept";
/** Refusals that say "two copies of this computer" (§5.1 兩份副本). */
const TWO_COPIES: readonly string[] = ["peer_clone_suspected", "bundle_stamp_clash", "bundle_sender_restored", "bundle_own_origin_ahead", "peer_device_restored"];

export function peerFailureText(error: unknown, unreachable: string): string {
  if (!(error instanceof ApiError)) return unreachable;
  const message = serverErrorMessage(error.code, undefined);
  // as ApiError does for a denial without a code it knows
  return error.status === 403 && message === serverErrorMessage(undefined, undefined) ? serverErrorMessage("forbidden", undefined) : message;
}

/** The browser version's words for a refusal where the server's own sentence, or the desktop's, would be wrong on it; null for any other. The sync line, and
 *  「改回連著伺服器」's dialog. `unauthorized` proves no removal (a server put back to before the pairing answers it too), and a browser has no "My devices"
 *  to choose in after a restore. */
export function browserRefusalSentence(code: string): string | null {
  if (code === "unauthorized") return t("Your server does not recognize this device. What you write here will not be sent there.");
  // the browser version goes on being written in after its server removed it, so its sentence says where those words stay
  if (isRemovalRefusal(code)) return t("This device has been removed from your server. What you write here will not be sent there.");
  if (RESTORED.includes(code)) return t("Your server was restored from a backup, so syncing stopped.");
  return null;
}

/** The sentence for a refusal (stopped, or waiting to go on by itself). */
function refusalSentence(code: string | null): string {
  const inBrowser = code && hostKind() !== "server" ? browserRefusalSentence(code) : null;
  if (inBrowser) return inBrowser;
  if (isRemovalRefusal(code)) return t("This computer was removed from your devices and no longer syncs. What is on it stays.");
  if (code && RESTORED.includes(code)) return t("Your server was restored from a backup, so syncing stopped.");
  if (code && JOIN_AGAIN.includes(code)) return t("This computer was away too long and has to join again to go on syncing.");
  if (code === DEVICE_ID_KEPT) return t("This computer's data was put back from a backup in a way that stops syncing. Join again to go on syncing.");
  if (code === "peer_hub_id_kept") return t("Your server was put back from a backup in a way that stops syncing. Restore it again the usual way to go on.");
  if (code && TWO_COPIES.includes(code)) return t("There may be two copies of this computer, or its data was put back to an earlier time. Syncing stopped.");
  if (code === "bundle_data_shape" || code === "join_data_shape") return t("Your server and this computer are on different versions. Update the older one first.");
  if (code === "peer_clock_apart") return t("This computer's clock and your server's are too far apart, so syncing is paused. Set this computer's time to automatic.");
  if (code === "peer_assumption_members") return t("Someone else is in this workspace now, so syncing between your devices is paused. It goes on by itself once they leave.");
  if (code === "peer_assumption_scope" || code === "peer_assumption_tables") return t("Syncing between your devices is paused for now. It goes on by itself once this is sorted out.");
  if (code === "peer_busy" || code === "merge_not_open" || code === "bundle_sender_joining" || code === "join_in_progress" || code === "workspace_busy" || code === "rate_limited") return t("Your server is busy taking in other changes. Syncing goes on in a minute.");
  return t("What came from your server could not be taken, so syncing stopped. Your data did not change.");
}

/** Writes whose time is still in the future: why they wait. `waitUntil` is known only when they are this device's own and the server refused them (backend
 *  services/peerJoin.ts): then from when, roughly, as the two clocks need not agree. Without it no time is promised and no clock is blamed.
 *    clockAheadSentence("2026-12-20T10:50:00Z", Date.parse("2026-12-20T10:00:00Z"))   // "… goes on by itself in 50 minutes …" */
function clockAheadSentence(waitUntil: string | null, now: number): string {
  if (!waitUntil) return t("Some changes have a time that is still in the future (a clock was set ahead), so syncing is paused. It goes on by itself once that time has passed. Check that this computer and your server set their time automatically.");
  return t("This computer's clock was ahead, so changes made then, and any made since, have a time that is still in the future and your server does not take them yet. Nothing is lost: syncing goes on by itself {when} (give or take a few minutes).", { when: fromNowLabel(waitUntil, now) });
}

/** What stopped the desktop's syncing for good, by the way back it has (§3.5, §3.6): `restored` (the server was restored from a backup: join again, the default,
 *  or rebuild the server from this computer), `removed`, `joinAgain` (away too long) or `twoCopies` (join again). Null while it syncs, retries or waits.
 *    hubTrouble({ standing: "stopped", refusal: "peer_hub_changed", … })   // "restored" */
export function hubTrouble(sync: HubSync): "restored" | "removed" | "joinAgain" | "twoCopies" | null {
  if (sync.standing !== "stopped" || !sync.refusal) return null;
  if (RESTORED.includes(sync.refusal)) return "restored";
  if (isRemovalRefusal(sync.refusal)) return "removed";
  if (JOIN_AGAIN.includes(sync.refusal) || sync.refusal === DEVICE_ID_KEPT) return "joinAgain";
  if (TWO_COPIES.includes(sync.refusal)) return "twoCopies";
  return null;
}

/** Changes that could not be taken in because of a fault in Onden (backend services/stuckBundle.ts): what happened, the notes it stopped at (by title; 「未命名」
 *  for one without), and that it goes on by itself once Onden is updated.
 *    stuckSentence(["讀書計畫"], lead)   // "… Stopped at: “讀書計畫”. It tries again by itself; updating Onden fixes it." */
function stuckSentence(titles: readonly string[], lead: string): string {
  const named = titles.map((title) => t("“{title}”", { title: displayTitle(title) })).join(t(", "));
  const at = named ? ` ${t("Stopped at: {notes}.", { notes: named })}` : "";
  return `${lead}${at} ${t("It tries again by itself; updating Onden fixes it.")}`;
}

/** The desktop's own line: synced (and when), not reachable (and when last), or why it stopped.
 *    hubSyncSentence({ standing: "synced", lastSyncAt: "…", refusal: null, nextTryAt: "…" })   // "Synced · 3 minutes ago" */
export function hubSyncSentence(sync: HubSync, now: number = Date.now()): string {
  // Attachments are a second step after the notes. The three sentences say only what holds for a copy that failed in either direction: nothing says where the file is kept.
  const media = [
    sync.mediaPending && sync.mediaPending > 0 ? t("Attachments not copied yet: {n}. They are tried again at the next sync.", { n: sync.mediaPending }) : null,
    sync.mediaDiffering && sync.mediaDiffering > 0 ? t("Attachments that differ between this device and the server: {n}. Neither copy was changed.", { n: sync.mediaDiffering }) : null,
    // a refusal of the server that holds the notes back too (a `peer_*` code) says what it says for the notes; any other failure is the generic line
    sync.mediaError ? (sync.mediaError.startsWith("peer_") ? refusalSentence(sync.mediaError) : t("Attachments could not be checked this time. They are tried again at the next sync.")) : null,
  ].filter((line): line is string => line !== null).join(" ");
  const withMedia = (line: string) => media ? `${line} ${media}` : line;
  switch (sync.standing) {
    case "never": return t("Not synced yet. It starts by itself in a moment.");
    case "synced": return withMedia(t("Synced · {when}", { when: agoLabel(sync.lastSyncAt, now) }));
    case "retrying":
      // the same backoff as no answer, for two refusals that are not about the connection: say which
      if (sync.refusal === "bundle_derivation_failed") {
        return sync.stuckOn
          ? stuckSentence(sync.stuckOn, t("Some changes from your server could not be taken in on this computer."))
          : t("Your server could not take in some changes from this computer. It tries again by itself; updating Onden on your server fixes it.");
      }
      if (sync.refusal === "peer_centre_older") return t("Your server is on an older version of Onden now. It tries again by itself.");
      // the browser version could not keep its copy (backend browser/peerNode.ts): a private window keeps nothing, or its storage is full; not the server
      if (sync.refusal === "peer_copy_not_kept") return t("This browser could not keep your notes (a private window, or too little space), so nothing was sent. It goes on by itself once it can keep them.");
      return sync.lastSyncAt
      ? t("Cannot reach your server (last synced {when}). It tries again by itself.", { when: compactWhenLabel(sync.lastSyncAt, new Date(now)) })
      : t("Cannot reach your server. It tries again by itself.");
    case "waiting":
    case "stopped": return sync.refusal === "stamp_clock_ahead" || sync.refusal === "stamp_clock_ahead_own" ? clockAheadSentence(sync.waitUntil, now) : refusalSentence(sync.refusal);
  }
}

/** One device on the server's list, as this server last saw it (the server never calls a device, so "cannot reach" is not something it knows).
 *    deviceSentence({ standing: "synced", lastSyncAt: "…", … })   // "Synced · 3 minutes ago" */
export function deviceSentence(device: Pick<PeerDevice, "standing" | "lastSyncAt" | "refusal" | "stuckOn">, now: number = Date.now()): string {
  switch (device.standing) {
    case "joining": return t("Added, not finished taking the notes yet.");
    case "two_copies": return t("There may be two copies of this device, or its data was put back to an earlier time. Syncing stopped: remove it, and add it again.");
    case "restored": return t("This server was restored from a backup after the device was added. The device has to join again.");
    case "refused": if (device.stuckOn) return stuckSentence(device.stuckOn, t("Some changes from this device could not be taken in on this server.")); return device.refusal === "peer_assumption_members"
      ? t("Paused: someone else is in this workspace.")
      : device.lastSyncAt ? t("Its last sync did not go through (last synced {when}).", { when: compactWhenLabel(device.lastSyncAt, new Date(now)) }) : t("Its last sync did not go through.");
    case "synced": return device.lastSyncAt ? t("Synced · {when}", { when: agoLabel(device.lastSyncAt, now) }) : t("Not synced yet.");
  }
}
