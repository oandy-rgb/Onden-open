// Settings › Your data › Join your devices: the desktop app's (or the browser version's) half of adding this computer to the owner's server (backend services/peerJoin.ts;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §5.3). The owner types the server's address, this computer shows a QR code and six digits,
// the owner scans it with the phone's camera (signed in to the server), or opens the same link in any signed-in browser (PairingCode.tsx), and confirms
// there with the password; then this computer takes the server's notes. The browser version may be a phone or a tablet: its sentences say "this device".
// It shows nothing at all unless the server under this page answers the join screen's routes (the desktop app or the browser version with the feature switched
// on). The browser version has no ways back that set its copy aside, and runs no jobs with outside effects (backend routes/peer.ts mounts those on the desktop
// only): its joined row shows the sync line and 「現在同步」 alone.

import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { reloadPage } from "../lib/pageUrl";
import { peerPairing, type HubState } from "../lib/data";
import { hubSyncSentence, hubTrouble } from "../lib/peerStatus";
import { tn, useT } from "../lib/i18n";
import { warnBeforeLeaving } from "../lib/pageHide";
import { hostCan, hostKind } from "../lib/hostCapabilities";
import { Button, FieldError, Modal } from "../components/ui";
import { DataRow } from "./DataRow";
import { PairingCode } from "./PairingCode";
import { ServerAddressFields } from "./ServerAddressFields";
import { DutyLine, HubWayBack, RejoinDifferences } from "./HubWayBack";
import "./JoinDevicesSetting.css";

const ASK_EVERY_MS = 2000;

export function JoinDevicesSetting() {
  const tr = useT();
  // the desktop app is a computer; the browser version may be a phone or a tablet as well, so its sentences say "this device"
  const computer = hostKind() === "server";
  const defaultName = () => (computer ? tr("This computer") : tr("My browser"));
  const [state, setState] = useState<HubState | null>(null);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("https://");
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState<"pairing" | "joining" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    let live = true;
    peerPairing.hubState().then((s) => { if (live) setState(s); }, () => { if (live) setState(null); });
    return () => { live = false; };
  }, []);

  // While the QR code is shown, ask the server every 2 seconds whether the phone confirmed.
  const waiting = open && state?.state === "pairing";
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      peerPairing.collect().then(
        (next) => { if (!live) return; setState(next); setProblem(null); if (next.state === "pairing") timer = setTimeout(ask, ASK_EVERY_MS); },
        (error: unknown) => {
          if (!live) return;
          const gone = error instanceof ApiError && (error.code === "peer_request_expired" || error.code === "peer_request_voided" || error.code === "peer_request_unknown");
          if (gone) setState({ state: "none" });
          else timer = setTimeout(ask, ASK_EVERY_MS); // the server did not answer this time: ask again
          setProblem(error instanceof ApiError ? error.message : tr("Your server could not be reached. Check the address and that this computer is on your own network, then try again."));
        },
      );
    };
    timer = setTimeout(ask, ASK_EVERY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [waiting, tr]);

  // Taking the notes in replaces this computer's (empty) workspace: the page must stay open until it is done.
  useEffect(() => (busy === "joining" ? warnBeforeLeaving(() => true) : undefined), [busy]);

  if (!state) return null;

  async function run<T>(what: "pairing" | "joining", step: () => Promise<T>): Promise<T | null> {
    setProblem(null);
    setBusy(what);
    try { return await step(); } catch (error) {
      setProblem(error instanceof ApiError ? error.message : tr("Your server could not be reached. Check the address and that this computer is on your own network, then try again."));
      return null;
    } finally { setBusy(null); }
  }
  const start = async () => { const next = await run("pairing", () => peerPairing.startPairing(address, name.trim() || defaultName())); if (next) setState(next); };
  const join = async () => { if (await run("joining", () => peerPairing.join())) setJoined(true); };
  const cancel = async () => { await peerPairing.cancel().catch(() => undefined); setState({ state: "none" }); setOpen(false); setProblem(null); };

  const title = tr("Join your devices");
  if (state.state === "joined") return <JoinedDevice hubUrl={state.hubUrl} sync={state.sync} onSynced={setState} />;
  // a rebuilt server's pairing (route A) is shown by JoinedDevice's own dialog; this screen meets it only after a reload, and offers to cancel it
  if (state.state === "pairing" && state.rebuilt && !open) {
    return <DataRow title={tr("My devices")} hint={tr("Waiting for your phone to confirm the rebuilt server.")}
      action={<Button type="button" variant="secondary" onClick={() => void cancel()}>{tr("Cancel")}</Button>} />;
  }
  return (
    <DataRow
      title={title}
      hint={computer
        ? tr("Makes this computer one of your devices: it takes a copy of all the notes of your server.")
        : tr("Makes this device one of your devices: it takes a copy of all the notes of your server.")}
      note={computer
        ? tr("This computer must have no notes of its own: after joining, what is on it is your server's notes. Version history, pictures and files do not go along yet.")
        : tr("This device must have no notes of its own here: after joining, what is on it is your server's notes. Version history, pictures and files do not go along yet.")}
      action={<Button type="button" variant="secondary" onClick={() => setOpen(true)}>{tr("Join your devices…")}</Button>}
    >
      {open && (
        <Modal label={title} busy={busy !== null} onClose={() => (state.state === "pairing" ? void cancel() : setOpen(false))}>
          <div className="join-devices">
            <h3 className="join-devices-title">{title}</h3>
            {state.state === "none" && (
              <>
                <ServerAddressFields address={address} onAddress={setAddress} name={name} onName={setName} computer={computer} />
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" onClick={() => void start()} disabled={busy !== null || address.trim().length < 9}>{tr("Next")}</Button>
                  <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy !== null}>{tr("Cancel")}</Button>
                </div>
              </>
            )}
            {state.state === "pairing" && (
              <>
                <PairingCode qr={state.qr} code={state.code} fine={tr("Good for 10 minutes.")} />
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" variant="secondary" onClick={() => void cancel()}>{tr("Cancel")}</Button>
                </div>
              </>
            )}
            {state.state === "added" && !joined && (
              <>
                <p role="status">{busy === "joining"
                  ? computer ? tr("Taking your server's notes into this computer… Keep Onden open until it is done.") : tr("Taking your server's notes into this device… Keep Onden open until it is done.")
                  : computer ? tr("Your phone confirmed. Now this computer takes all the notes of your server.") : tr("Confirmed. Now this device takes all the notes of your server.")}</p>
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" onClick={() => void join()} disabled={busy !== null}>{problem ? tr("Try again") : tr("Take the notes")}</Button>
                </div>
              </>
            )}
            {joined && (
              <>
                <p role="status">{computer ? tr("Done: this computer has your server's notes. Onden opens again to show them.") : tr("Done: this device has your server's notes. Onden opens again to show them.")}</p>
                <div className="join-devices-actions"><Button type="button" onClick={reloadPage}>{tr("Open again")}</Button></div>
              </>
            )}
          </div>
        </Modal>
      )}
    </DataRow>
  );
}

/** This computer once joined (§5.3): where its syncing stands, 「現在同步」, and what happens as Onden closes. The schedule syncs by itself (backend
 *  services/peerSchedule.ts); the line is read again after a sync by hand, and every half minute while the row is open. When syncing stopped for good, the
 *  ways back (HubWayBack); after joining again, the notes that differ (RejoinDifferences); where the jobs with outside effects run (DutyLine). */
function JoinedDevice({ hubUrl, sync, onSynced }: { hubUrl: string; sync: Extract<HubState, { state: "joined" }>["sync"]; onSynced: (state: HubState) => void }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // only a joined answer: a rebuilt server's pairing waiting (route A, HubWayBack's dialog) must not take this row away under its dialog
    const timer = setInterval(() => { peerPairing.hubState().then((next) => { if (live && next?.state === "joined") onSynced(next); }, () => undefined); }, READ_AGAIN_MS);
    return () => { live = false; clearInterval(timer); };
  }, [onSynced]);
  const trouble = hubTrouble(sync);
  // the browser version (its backend in this page) has none of the ways back nor the duty: backend routes/peer.ts mounts them on the desktop only
  const desktop = hostKind() === "server";
  const syncNow = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await peerPairing.syncNow();
      const next = await peerPairing.hubState();
      if (next) onSynced(next);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : tr("Your server could not be reached. Check that this computer is on your own network, then try again."));
    } finally { setBusy(false); }
  };
  return (
    <DataRow
      title={tr("This device")}
      hint={<><span role="status">{busy ? tr("Syncing…") : <>
        {sync.unsent > 0 && tn("1 change has not reached your server yet.", "{n} changes have not reached your server yet.", sync.unsent)}
        {!(sync.unsent > 0 && sync.standing === "synced") && <> {hubSyncSentence(sync)}</>}
      </>}</span><br />{tr("Your server: {address}", { address: hubUrl })}</>}
      note={desktop
        ? tr("Onden syncs once more before it closes; while it is closed, it does not sync. To remove a device, use My devices on your phone or on the server's page. Version history, pictures and files do not go along yet.")
        // one of the owner's devices lists the server's devices right below this row, and removes one there (settings/MyDevicesSetting.tsx)
        : hostCan("deviceSync")
          ? tr("This browser syncs while Onden is open in it; what is written after it closes is sent the next time it opens. Your server's list of devices is below; a device can be removed there. Version history, pictures and files do not go along yet.")
          : tr("This browser syncs while Onden is open in it; what is written after it closes is sent the next time it opens. To remove a device, use My devices on your phone or on the server's page. Version history, pictures and files do not go along yet.")}
      action={<Button type="button" variant="secondary" onClick={() => void syncNow()} disabled={busy}>{tr("Sync now")}</Button>}
    >
      {problem && <FieldError>{problem}</FieldError>}
      {desktop && trouble && <HubWayBack trouble={trouble} hubUrl={hubUrl} onState={onSynced} />}
      {desktop && <RejoinDifferences />}
      {desktop && <DutyLine />}
    </DataRow>
  );
}
const READ_AGAIN_MS = 30_000;
