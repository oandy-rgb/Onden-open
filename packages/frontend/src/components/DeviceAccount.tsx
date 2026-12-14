// The account panel's parts that exist only on one of the owner's devices (lib/hostCapabilities.ts "localNode"; docs/architecture/proposals/
// local-node-account-mode-2026-12-07.md §6.2): loaded only there (components/AccountPanel.tsx), so a page with a server does not carry them at start.
//   <DeviceIdentity />            the account is the server's: its person, as the people came from that server with the notes (the name of this
//                                 browser's own sign-in is the browser's, not the person's), and the server's address (one the person typed when joining)
//   confirmDeviceSignOut(unsent)  what is not sent stays here (signing out deletes nothing), but the person is told how much, and may send it first

import { useEffect, useState } from "react";
import { peerPairing, reads } from "../lib/data";
import { useMyActorId } from "../lib/appStore";
import { displayTitle } from "../lib/noteLabel";
import { t, tn, useT } from "../lib/i18n";
import { hostHubUrl } from "../lib/hostCapabilities";
import { confirmDialog } from "./ConfirmDialog";

export default function DeviceIdentity() {
  const tr = useT();
  const hub = hostHubUrl();
  const actorId = useMyActorId();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (hub === null || actorId === null) return;
    let live = true;
    reads.people.actors<{ id: string; name: string }>().then((people) => { if (live) setName(people.find((p) => p.id === actorId)?.name ?? null); }, () => undefined);
    return () => { live = false; };
  }, [hub, actorId]);
  if (hub === null) return null;
  let server = hub;
  try { server = new URL(hub).host; } catch { /* shown as typed */ }
  return <><strong>{displayTitle(name ?? "")}</strong><span>{tr("Your account on {server}", { server })}</span></>;
}

/** Whether to go on signing out: true at once with nothing unsent; with some, asks, and sends them first when the person agrees (a sync that cannot go
 *  through now changes nothing here: the changes stay on this device and go out at a later exchange). */
export async function confirmDeviceSignOut(unsent: number): Promise<boolean> {
  if (unsent <= 0) return true;
  const message = tn(
    "1 change made here is not on your server yet. Signing out deletes nothing on this device; send it first?",
    "{n} changes made here are not on your server yet. Signing out deletes nothing on this device; send them first?", unsent);
  if (!(await confirmDialog(message, { confirmLabel: t("Sync, then sign out") }))) return false;
  await peerPairing.syncNow().catch(() => undefined);
  return true;
}
