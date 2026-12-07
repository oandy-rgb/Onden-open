// Settings › Your data › Join your devices: the desktop app's half of adding this computer to the owner's server (backend services/peerJoin.ts;
// docs/architecture/proposals/own-node-transport-2026-11-22.md §5.3). The owner types the server's address, this computer shows a QR code and six digits,
// the owner scans it with the phone (signed in to the server) and confirms there with the password; then this computer takes the server's notes.
// It shows nothing at all unless the server under this page answers the join screen's routes (the desktop app with the feature switched on).

import { useEffect, useState } from "react";
import { ApiError, reloadPage } from "../lib/api";
import { peerPairing, type HubState } from "../lib/data";
import { hubSyncSentence } from "../lib/peerStatus";
import { DEVICE_NAME_MAX } from "@onden/markdown/contract";
import { useT } from "../lib/i18n";
import { warnBeforeLeaving } from "../lib/pageHide";
import { QrCode } from "../components/QrCode";
import { Button, FieldError, Modal, TextField } from "../components/ui";
import { DataRow } from "./DataRow";
import "./JoinDevicesSetting.css";

const ASK_EVERY_MS = 2000;

export function JoinDevicesSetting() {
  const tr = useT();
  const [state, setState] = useState<HubState | null>(null);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("https://");
  const [name, setName] = useState(() => tr("This computer"));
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
  const start = async () => { const next = await run("pairing", () => peerPairing.startPairing(address, name.trim() || tr("This computer"))); if (next) setState(next); };
  const join = async () => { if (await run("joining", () => peerPairing.join())) setJoined(true); };
  const cancel = async () => { await peerPairing.cancel().catch(() => undefined); setState({ state: "none" }); setOpen(false); setProblem(null); };

  const title = tr("Join your devices");
  if (state.state === "joined") return <JoinedDevice hubUrl={state.hubUrl} sync={state.sync} onSynced={setState} />;
  return (
    <DataRow
      title={title}
      hint={tr("Makes this computer one of your devices: it takes a copy of all the notes of your server.")}
      note={tr("This computer must have no notes of its own: after joining, what is on it is your server's notes. Version history, pictures and files do not go along yet.")}
      action={<Button type="button" variant="secondary" onClick={() => setOpen(true)}>{tr("Join your devices…")}</Button>}
    >
      {open && (
        <Modal label={title} busy={busy !== null} onClose={() => (state.state === "pairing" ? void cancel() : setOpen(false))}>
          <div className="join-devices">
            <h3 className="join-devices-title">{title}</h3>
            {state.state === "none" && (
              <>
                <label className="join-devices-field">
                  <span>{tr("Your server's address")}</span>
                  <TextField type="url" value={address} inputMode="url" autoComplete="url" onChange={(event) => setAddress(event.target.value)} />
                </label>
                <label className="join-devices-field">
                  <span>{tr("A name for this computer, as your phone will show it")}</span>
                  <TextField value={name} maxLength={DEVICE_NAME_MAX} onChange={(event) => setName(event.target.value)} />
                </label>
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" onClick={() => void start()} disabled={busy !== null || address.trim().length < 9}>{tr("Next")}</Button>
                  <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy !== null}>{tr("Cancel")}</Button>
                </div>
              </>
            )}
            {state.state === "pairing" && (
              <>
                <div className="join-devices-pair">
                  <QrCode text={state.qr} label={tr("QR code to scan with your phone")} />
                  <div className="join-devices-pair-text">
                    <p>{tr("Scan this code with your phone, signed in to your server.")}</p>
                    <p>{tr("Type this number on your phone:")}</p>
                    <p className="join-devices-code">{state.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
                    <p className="join-devices-fine">{tr("Good for 10 minutes.")}</p>
                  </div>
                </div>
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" variant="secondary" onClick={() => void cancel()}>{tr("Cancel")}</Button>
                </div>
              </>
            )}
            {state.state === "added" && !joined && (
              <>
                <p role="status">{busy === "joining"
                  ? tr("Taking your server's notes into this computer… Keep Onden open until it is done.")
                  : tr("Your phone confirmed. Now this computer takes all the notes of your server.")}</p>
                {problem && <FieldError>{problem}</FieldError>}
                <div className="join-devices-actions">
                  <Button type="button" onClick={() => void join()} disabled={busy !== null}>{problem ? tr("Try again") : tr("Take the notes")}</Button>
                </div>
              </>
            )}
            {joined && (
              <>
                <p role="status">{tr("Done: this computer has your server's notes. Onden opens again to show them.")}</p>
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
 *  services/peerSchedule.ts); the line is read again after a sync by hand, and every half minute while the row is open. */
function JoinedDevice({ hubUrl, sync, onSynced }: { hubUrl: string; sync: Extract<HubState, { state: "joined" }>["sync"]; onSynced: (state: HubState) => void }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setInterval(() => { peerPairing.hubState().then((next) => { if (live && next) onSynced(next); }, () => undefined); }, READ_AGAIN_MS);
    return () => { live = false; clearInterval(timer); };
  }, [onSynced]);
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
      title={tr("My devices")}
      hint={<><span role="status">{busy ? tr("Syncing…") : hubSyncSentence(sync)}</span><br />{tr("Your server: {address}", { address: hubUrl })}</>}
      note={tr("Onden syncs once more before it closes; while it is closed, it does not sync. To remove a device, use My devices on your phone or on the server's page. Version history, pictures and files do not go along yet.")}
      action={<Button type="button" variant="secondary" onClick={() => void syncNow()} disabled={busy}>{tr("Sync now")}</Button>}
    >
      {problem && <FieldError>{problem}</FieldError>}
    </DataRow>
  );
}
const READ_AGAIN_MS = 30_000;
