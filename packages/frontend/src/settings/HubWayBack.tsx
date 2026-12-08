// The desktop's ways back once its syncing stopped for good, and what follows a new join (docs/architecture/proposals/own-node-transport-2026-11-22.md §3.5, §3.6,
// §5.1; backend services/peerRejoin.ts, services/peerJoin.ts startPairing `rebuilt`, services/dutyNode.ts). Shown inside My devices on the desktop
// (settings/JoinDevicesSetting.tsx JoinedDevice):
//
//   HubWayBack          removed, away too long, two copies: 「這台重新加入…」. The server restored from a backup: 「這台重新加入（建議）」 or 「用這台重建伺服器…」,
//                       whose warning must be ticked before anything goes on (the server also refuses without it). Joining again keeps this computer whole in a
//                       backup, clears it as Onden opens again, and the owner then pairs it like a new computer.
//   RejoinDifferences   after joining again: the notes whose text before the clearing differs from now; each opens both texts and 「放回這一份」.
//   DutyLine            where reminders, repeating tasks, feeds and outside calendars run: offered here after the server has been out of reach for days.
// No code, id or time in milliseconds is shown (decisions/ui-no-technical-details.md); refusals are worded by lib/serverErrors.ts through ApiError.message.

import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { loadPeerWaysBack, peerPairing, type Difference, type Duty, type HubState } from "../lib/data";
import { desktopRelaunch } from "../lib/desktopBridge";
import { useT } from "../lib/i18n";
import { confirmDialog } from "../components/ConfirmDialog";
import { QrCode } from "../components/QrCode";
import { Button, Checkbox, FieldError, Modal } from "../components/ui";
import { ServerAddressFields } from "./ServerAddressFields";

/** After this many whole days without reaching the server, the desktop offers to run the jobs with outside effects itself (§2.13, §5.1 值班暫停). */
const DUTY_OFFER_AFTER_DAYS = 3;
const ASK_EVERY_MS = 2000;

const useProblem = () => {
  const tr = useT();
  return (error: unknown) => (error instanceof ApiError ? error.message : tr("Your server could not be reached. Check that this computer is on your own network, then try again."));
};

/** Ask once, keep this computer whole in a backup, and open Onden again to clear it (the backend's entry does that before it opens the database). */
function useJoinAgain(): { joinAgain: () => Promise<void>; busy: boolean; problem: string | null } {
  const tr = useT();
  const plain = useProblem();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const joinAgain = async () => {
    const sure = await confirmDialog(
      tr("Onden keeps everything on this computer as one backup first, then clears this computer and opens again. Add it to your devices again after that, as the first time; the notes that differ from your server's are listed for you to look through."),
      { title: tr("Join again?"), confirmLabel: tr("Keep a backup and clear") },
    );
    if (!sure) return;
    setBusy(true);
    setProblem(null);
    try {
      await (await loadPeerWaysBack()).leave();
      const relaunch = desktopRelaunch();
      if (relaunch) await relaunch();
      else setProblem(tr("Close Onden and open it again: this computer is cleared as it opens."));
    } catch (error) {
      setProblem(plain(error));
    } finally { setBusy(false); }
  };
  return { joinAgain, busy, problem };
}

export function HubWayBack({ trouble, hubUrl, onState }: { trouble: "restored" | "removed" | "joinAgain" | "twoCopies"; hubUrl: string; onState: (state: HubState) => void }) {
  const tr = useT();
  const { joinAgain, busy, problem } = useJoinAgain();
  const [rebuilding, setRebuilding] = useState(false);
  if (trouble !== "restored") {
    return (
      <div className="hub-way-back">
        <Button type="button" onClick={() => void joinAgain()} disabled={busy}>{tr("Join again…")}</Button>
        {problem && <FieldError>{problem}</FieldError>}
      </div>
    );
  }
  return (
    <div className="hub-way-back">
      <div className="join-devices-actions">
        <Button type="button" onClick={() => void joinAgain()} disabled={busy}>{tr("Join again (recommended)")}</Button>
        <Button type="button" variant="secondary" onClick={() => setRebuilding(true)} disabled={busy}>{tr("Rebuild the server from this computer…")}</Button>
      </div>
      {problem && <FieldError>{problem}</FieldError>}
      {rebuilding && <RebuildServer hubUrl={hubUrl} onClose={() => setRebuilding(false)} onState={onState} />}
    </div>
  );
}

/** Route A (§3.6): the warning, ticked; this computer's file opened on an empty server; then this computer pairs with it as joined (QR code, the phone confirms). */
function RebuildServer({ hubUrl, onClose, onState }: { hubUrl: string; onClose: () => void; onState: (state: HubState) => void }) {
  const tr = useT();
  const plain = useProblem();
  const [understood, setUnderstood] = useState(false);
  const [address, setAddress] = useState(hubUrl);
  const [name, setName] = useState(() => tr("This computer"));
  const [pairing, setPairing] = useState<Extract<HubState, { state: "pairing" }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!pairing) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      peerPairing.collect().then(
        (next) => { if (!live) return; if (next.state === "pairing") { timer = setTimeout(ask, ASK_EVERY_MS); return; } onState(next); onClose(); },
        (error: unknown) => {
          if (!live) return;
          const gone = error instanceof ApiError && (error.code === "peer_request_expired" || error.code === "peer_request_voided" || error.code === "peer_request_unknown" || error.code === "peer_not_rebuilt");
          if (gone) setPairing(null); else timer = setTimeout(ask, ASK_EVERY_MS);
          setProblem(plain(error));
        },
      );
    };
    timer = setTimeout(ask, ASK_EVERY_MS);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asks while this pairing waits; `plain` only words an error
  }, [pairing, onState, onClose]);

  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await (await loadPeerWaysBack()).startRebuilt(address, name.trim() || tr("This computer"));
      if (next.state === "pairing") setPairing(next);
    } catch (error) { setProblem(plain(error)); } finally { setBusy(false); }
  };
  const cancel = async () => { if (pairing) await peerPairing.cancel().catch(() => undefined); onClose(); };
  const title = tr("Rebuild the server from this computer");
  return (
    <Modal label={title} busy={busy} onClose={() => void cancel()}>
      <div className="join-devices">
        <h3 className="join-devices-title">{title}</h3>
        {!pairing && (
          <>
            <p role="alert">{tr("Your server's version history, older handwriting, pictures and files will all be gone; this computer has none of them. What was written only on the server after its backup does not come back either. Use this only when the server's backup is broken or too old.")}</p>
            <label className="ui-checkbox"><Checkbox checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /><span>{tr("I understand that these will be gone")}</span></label>
            {understood && (
              <>
                <ol className="hub-way-back-steps">
                  <li>{tr("On this computer, make a file of your notes: Settings › Your data › Take your notes to another device.")}</li>
                  <li>{tr("On your server, set up afresh, open that file.")}</li>
                  <li>{tr("Then type the server's address here, and scan the code with your phone.")}</li>
                </ol>
                <ServerAddressFields address={address} onAddress={setAddress} name={name} onName={setName} />
              </>
            )}
            {problem && <FieldError>{problem}</FieldError>}
            <div className="join-devices-actions">
              <Button type="button" onClick={() => void start()} disabled={!understood || busy || address.trim().length < 9}>{tr("Next")}</Button>
              <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{tr("Cancel")}</Button>
            </div>
          </>
        )}
        {pairing && (
          <>
            <div className="join-devices-pair">
              <QrCode text={pairing.qr} label={tr("QR code to scan with your phone")} />
              <div className="join-devices-pair-text">
                <p>{tr("Scan this code with your phone, signed in to your server.")}</p>
                <p>{tr("Type this number on your phone:")}</p>
                <p className="join-devices-code">{pairing.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
                <p className="join-devices-fine">{tr("Good for 10 minutes. This computer keeps its notes: it does not take them again.")}</p>
              </div>
            </div>
            {problem && <FieldError>{problem}</FieldError>}
            <div className="join-devices-actions"><Button type="button" variant="secondary" onClick={() => void cancel()}>{tr("Cancel")}</Button></div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** After joining again (§3.5 step 4): the notes that differ from before the clearing, both texts of each, 「放回這一份」, and 「都看完了」. */
export function RejoinDifferences() {
  const tr = useT();
  const plain = useProblem();
  const [list, setList] = useState<{ notes: Difference[] } | null>(null);
  const [open, setOpen] = useState<(Difference & { kept: string; now: string | null }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadPeerWaysBack().then((ways) => ways.differences()).then((found) => { if (live) setList(found); }, () => undefined);
    return () => { live = false; };
  }, []);
  if (!list) return null;

  const show = async (note: Difference) => {
    setProblem(null);
    try { setOpen({ ...note, ...(await (await loadPeerWaysBack()).difference(note.id)) }); } catch (error) { setProblem(plain(error)); }
  };
  const putBack = async () => {
    if (!open) return;
    setBusy(true);
    setProblem(null);
    try {
      await (await loadPeerWaysBack()).putBack(open.id, open.now);
      setList((l) => (l ? { notes: l.notes.filter((n) => n.id !== open.id) } : l));
      setOpen(null);
    } catch (error) { setProblem(plain(error)); } finally { setBusy(false); }
  };
  const finish = async () => {
    try { await (await loadPeerWaysBack()).finishDifferences(); setList(null); } catch (error) { setProblem(plain(error)); }
  };
  return (
    <div className="hub-differences">
      <p>{list.notes.length === 0
        ? tr("Every note this computer had before it was cleared is the same as now.")
        : tr("{n} notes on this computer were different before it was cleared. Look at each and put back the one you want.", { n: list.notes.length })}</p>
      <ul className="my-devices" aria-label={tr("Notes that differ")}>
        {list.notes.map((note) => (
          <li key={note.id} className="my-devices-item">
            <div className="my-devices-text">
              <p className="my-devices-name">{note.title || tr("Untitled")}</p>
              <p className="my-devices-status">{note.kind === "missing" ? tr("Not on this computer now") : tr("Different now")}</p>
            </div>
            <div className="my-devices-actions"><Button type="button" variant="secondary" onClick={() => void show(note)}>{tr("Look at both")}</Button></div>
          </li>
        ))}
      </ul>
      {problem && !open && <FieldError>{problem}</FieldError>}
      <div className="join-devices-actions"><Button type="button" variant="secondary" onClick={() => void finish()}>{tr("Done looking")}</Button></div>
      {open && (
        <Modal label={open.title || tr("Untitled")} busy={busy} onClose={() => setOpen(null)}>
          <div className="join-devices hub-differences-pair">
            <h3 className="join-devices-title">{open.title || tr("Untitled")}</h3>
            <section>
              <h4>{tr("Before this computer was cleared")}</h4>
              <pre className="hub-differences-text">{open.kept}</pre>
            </section>
            <section>
              <h4>{tr("Now")}</h4>
              {open.now === null ? <p>{tr("This note is not on this computer now. Putting it back makes it a new note.")}</p> : <pre className="hub-differences-text">{open.now}</pre>}
            </section>
            {problem && <FieldError>{problem}</FieldError>}
            <div className="join-devices-actions">
              <Button type="button" onClick={() => void putBack()} disabled={busy}>{tr("Put this one back")}</Button>
              <Button type="button" variant="secondary" onClick={() => setOpen(null)} disabled={busy}>{tr("Keep what is there now")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Where reminders, repeating tasks, feeds and outside calendars run (§2.13, §5.1 值班暫停), on the desktop: here (and back to the server), or on the server, with
 *  「改在這台跑」 offered after DUTY_OFFER_AFTER_DAYS days without reaching it. Nothing while the server runs them and is reachable. */
export function DutyLine() {
  const tr = useT();
  const plain = useProblem();
  const [duty, setDuty] = useState<Duty | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadPeerWaysBack().then((ways) => ways.duty()).then((d) => { if (live) setDuty(d); }, () => undefined);
    return () => { live = false; };
  }, []);
  if (!duty || duty.node !== "desktop") return null;
  const away = duty.serverAwayDays;
  if (duty.where === "server" && (away === null || away < DUTY_OFFER_AFTER_DAYS)) return null;
  const move = async (here: boolean) => {
    setBusy(true);
    setProblem(null);
    try { setDuty(await (await loadPeerWaysBack()).moveDuty(here)); } catch (error) { setProblem(plain(error)); } finally { setBusy(false); }
  };
  return (
    <div className="hub-duty">
      {duty.where === "here"
        ? <p>{tr("Repeating tasks, reminders and calendar updates run on this computer now.")}</p>
        : <p>{tr("Repeating tasks, reminders and calendar updates run on your server; it has been out of reach for {n} days, so they are paused.", { n: away ?? 0 })}</p>}
      <Button type="button" variant="secondary" onClick={() => void move(duty.where !== "here")} disabled={busy}>
        {duty.where === "here" ? tr("Run them on the server again") : tr("Run them on this computer")}
      </Button>
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}
