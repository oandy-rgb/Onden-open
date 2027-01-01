// The browser version, taking a file from another device: "從另一台裝置帶過來" (the device that made the file: settings/DeviceFileSetting.tsx).
// Opened instead of the app, so nothing writes while the file is taken in (the backend also refuses ordinary writes meanwhile:
// workspace_joining). The file is taken into an EMPTY copy. A copy with content of its own is erased for it only after the chosen file
// has been taken into a trial copy (tryFile.ts) and the person has confirmed; until then this device is as it was. Words are plain; no
// ids, codes, file formats.
//
// What can end it (docs/architecture/browser-app.md §18): taken in and saved here (then the page reloads into those notes); refused
// or cut off before the notes are all in (then this copy is empty again, the backend's guarantee, and the screen says so); a page closed
// in the middle (the next start finds the marker `joining` in browserApp/bringNotes.ts and says the same). The notes in but their earlier
// versions not all in (the file stopped in that part, or that part was refused): the screen says exactly that, never "done", and offers
// the same file again (it goes on from where it stopped) or to stop waiting for them (the notes stay). Opening the screen again on such a
// copy (BringEntry, settings) comes back to that question.

import { useEffect, useRef, useState } from "react";
import { Button, FieldError, FileInput } from "../components/ui";
import "../lib/i18n.app"; // the screen stands alone, before the app: it brings its own dictionary
import { reloadPage } from "../lib/api";
import { eraseBrowserCopy } from "../lib/browserAppBridge";
import type { JoinFileResult, WorkerClient } from "../lib/browserAppWorker";
import { keepBroughtFile, takeBroughtFile } from "../lib/broughtFile";
import { deviceFileRefusal, holdsSummary, isNotEmpty, type JoinHolds, type SnapshotReadiness } from "../lib/deviceFile";
import { deviceFileHistory, reads, writeErrors } from "../lib/data";
import { dictionariesReady, t } from "../lib/i18n";
import { keepScreenAwake } from "../lib/webLock";
import { warnBeforeLeaving } from "../lib/pageHide";
import { ensureWordingFor } from "../lib/serverErrors";
import { storageStatus, type StorageStatus } from "../lib/storagePersist";
import { sizeLabel } from "../lib/data";
import { confirmDialog } from "../components/ConfirmDialog";
import { confirmEraseEverything, joinGaveUp, needsAnotherFile, joinedDevicePhase, keptBytesOf, lacksRoom, roomNeeded, writeBringState } from "./bringNotes";
import { tryFile } from "./tryFile";
import "./BrowserAppShell.css";
import "./BringNotes.css";

type Phase =
  | { kind: "checking" }
  | { kind: "make-room"; holds: JoinHolds; refused?: string }
  | { kind: "choose"; note: "interrupted" | "wrong-file" | "no-room" | null; need?: number; free?: number }
  | { kind: "reading"; readBytes: number; totalBytes: number }
  /** `refill`: only the earlier versions came, into notes that were here already (a device that had none of them). */
  | { kind: "done"; textOnly: boolean; leftOut: number; refill?: boolean }
  /** The notes are here; their earlier versions are not all here. `reason`: why they stopped coming, in words (none: the file stopped in that part). */
  | { kind: "notes-in"; reason: string | null; failed?: string }
  /** The person stopped waiting for the earlier versions: the notes stay. */
  | { kind: "stopped" }
  /** The chosen file is being taken into a trial copy; this device is untouched. */
  | { kind: "checking-file"; holds: JoinHolds; readBytes: number; totalBytes: number }
  /** The notes are here and none of their earlier versions (joined before files carried them, or the person stopped waiting): a file of the device the notes came
   *  from brings only them in. `reason`: why the last file did not, in words. */
  | { kind: "no-history"; reason: string | null }
  /** `notesHere`: the device had its notes before this file; they are what loads next, as they were. */
  | { kind: "failed"; message: string; empty: boolean; notesHere?: boolean; anotherFile?: boolean };

/** The first line of the file says it is one Onden made (a `hello`): a wrong file is told at once, before this copy is touched. */
async function looksLikeAFileFromAnotherDevice(file: Blob): Promise<boolean> {
  const reader = file.stream().getReader();
  try {
    const { value } = await reader.read();
    const first = new TextDecoder().decode(value ?? new Uint8Array()).split("\n")[0] ?? "";
    return (JSON.parse(first) as { kind?: unknown }).kind === "hello";
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const noRoomWords = (need: number, free: number): string =>
  t("There is not enough room for it: about {need} are needed and about {free} are free. Free some space, or use a device with more room.", { need: sizeLabel(need), free: sizeLabel(free) });

/** Why the earlier versions did not all come, once the notes are in: a refusal of the history part in its own words; any other code's sentence speaks of a copy
 *  that is empty again, which this one is not, so it is said in general words. One rule for the answer and the refusal. */
async function historyReason(code: string): Promise<string> {
  // the next step each says is the right one with the notes here: another version (update and make it again), a changed file (copy it again)
  if (code === "join_page_changed") return t("Part of this file is not what this device took its notes from: it was changed or damaged on the way. Copy the file from your other device again and give it to this device.");
  if (!code.startsWith("join_history_") && code !== "join_data_shape") return t("The last file did not bring them all in. Give this device the whole file again.");
  await ensureWordingFor(code);
  return deviceFileRefusal(409, code, JSON.stringify({ error: code })).message;
}

/** The browser did not keep what the database now holds (the worker's `kept`): said without a cause the page does not know. `no-storage`: this browser keeps
 *  nothing for the site at all; otherwise it refused the write (full, or site data blocked: it does not say which). */
const notKeptWords = (detail: string | null): string => detail === "no-storage"
  ? t("Nothing can be stored here (a private window, or stored data turned off), so what the file brought could not be kept. Open Onden in an ordinary window and try again.")
  : t("Onden was not allowed to store what the file brought, so it was not kept. Free some space or allow data to be kept, then try again.");

async function refusalMessage(result: Extract<JoinFileResult, { ok: false }>): Promise<string> {
  await ensureWordingFor(result.error);
  if (result.error === null) return t("The file could not be read all the way.");
  return deviceFileRefusal(result.status, result.error, JSON.stringify({ error: result.error })).message;
}

export default function BringNotes({ client, interrupted, onLeave }: { client: WorkerClient; interrupted: boolean; onLeave: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [ready, setReady] = useState(false);
  const working = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    void (async () => {
      await dictionariesReady();
      const [readiness, status] = await Promise.all([reads.workspace.snapshotReadiness().catch((): SnapshotReadiness | null => null), storageStatus()]);
      if (!current) return;
      setStorage(status);
      setReady(true);
      // A file already filled this device (the page went away before it heard so, or the notes are in and their earlier versions are not all in):
      // the screen says what the database holds, never "nothing was kept" and never "done" while versions are still on the way.
      const joined = joinedDevicePhase(readiness);
      if (joined) {
        writeBringState(null);
        setPhase(joined);
        if (joined.kind === "done" && !joined.textOnly && joined.leftOut === 0) setTimeout(reloadPage, 3500);
        return;
      }
      // chosen before this device was erased for it (below); dropped if the erase left anything
      const brought = await takeBroughtFile();
      if (!current) return;
      if (isNotEmpty(readiness)) setPhase({ kind: "make-room", holds: readiness.holds });
      else {
        setPhase({ kind: "choose", note: interrupted ? "interrupted" : null });
        if (brought) void takeRef.current(brought);
      }
    })();
    return () => { current = false; };
  }, [interrupted]);

  // While the file is read the page must not close (the notes would not be kept) and the phone should not sleep.
  const reading = phase.kind === "reading";
  useEffect(() => {
    if (!reading) return;
    const release = keepScreenAwake();
    const stop = warnBeforeLeaving(() => true);
    return () => { release(); stop(); };
  }, [reading]);

  async function leave() {
    writeBringState(null);
    onLeave();
  }

  /** A device with content of its own: the file is judged first, and only a file a fresh copy takes, confirmed by the person, erases anything. */
  async function checkThenErase(file: Blob, holds: JoinHolds) {
    const back = (refused: string) => { working.current = false; setPhase({ kind: "make-room", holds, refused }); };
    if (working.current) return;
    if (!(await looksLikeAFileFromAnotherDevice(file))) { back(t("That is not a file made on your other device. Choose the file you made there, under Settings › Data and backup.")); return; }
    const status = await storageStatus();
    // what this device holds now is freed by the erase
    const free = status.quotaBytes !== null && status.usedBytes !== null ? status.quotaBytes - status.usedBytes + (client.lastSaveState()?.lastCopyBytes ?? 0) : null;
    const kept = await keptBytesOf(file, false);
    if (lacksRoom(kept, free)) { back(noRoomWords(roomNeeded(kept), free ?? 0)); return; }
    working.current = true;
    setPhase({ kind: "checking-file", holds, readBytes: 0, totalBytes: file.size });
    let result: JoinFileResult;
    try {
      result = await tryFile(file, (readBytes, totalBytes) => setPhase({ kind: "checking-file", holds, readBytes, totalBytes }));
    } catch {
      back(t("The file could not be checked. Try again."));
      return;
    }
    if (!result.ok) { back(await refusalMessage(result)); return; }
    // An empty copy takes the notes even when the earlier versions are cut off or refused; a whole file always ends "done". Such a file erases nothing.
    if (result.history !== "done") { back(t("This file was not taken: the earlier versions in it could not all be read. Make the file again on your other device, then choose it here.")); return; }
    if (!(await confirmEraseEverything(holds))) { working.current = false; setPhase({ kind: "make-room", holds }); return; }
    try {
      // held before anything is erased: a browser that cannot hold it costs nothing
      await keepBroughtFile(file);
    } catch {
      back(t("This browser could not hold the file while erasing. Free some space, then try again."));
      return;
    }
    writeBringState("pending");
    try {
      await eraseBrowserCopy(client);
    } catch {
      // saving on this page has stopped: both ways on from here reopen it. The file held for after the erase is dropped, nothing having been made room for
      writeBringState(null);
      await takeBroughtFile().catch(() => null);
      working.current = false;
      setPhase({ kind: "failed", message: t("This browser could not erase what was here, so the file was not taken. Saving on this page has stopped: reopen it."), empty: false, notesHere: false, anotherFile: false });
      return;
    }
    reloadPage();
  }

  async function take(file: Blob) {
    if (working.current) return;
    if (!(await looksLikeAFileFromAnotherDevice(file))) { setPhase({ kind: "choose", note: "wrong-file" }); return; }
    const status = await storageStatus();
    const free = status.quotaBytes !== null && status.usedBytes !== null ? status.quotaBytes - status.usedBytes : null;
    // a device that has its notes and none of their earlier versions: the file brings only those in, the notes are not in question
    const refill = phase.kind === "no-history";
    // the notes are here already (a refill, or the same file again for the rest): they are kept as they are whatever the file does
    const notesHere = refill || phase.kind === "notes-in";
    // the room it needs is for what is kept (not the notes again), and, on a device that has its notes, for the copy that holds them: every save writes the whole
    // copy again beside the one saved (worker snapshotStore), so a copy that grows needs its whole new size free
    const kept = await keptBytesOf(file, notesHere);
    const copy = notesHere ? client.lastSaveState()?.lastCopyBytes ?? status.usedBytes ?? 0 : 0;
    if (lacksRoom(kept, free, copy)) {
      // said on the screen the device is on: a device that has its notes stays on its own question, never the empty device's
      const words = noRoomWords(roomNeeded(kept, copy), free ?? 0);
      if (phase.kind === "no-history") setPhase({ kind: "no-history", reason: words });
      else if (phase.kind === "notes-in") setPhase({ ...phase, failed: words });
      else setPhase({ kind: "choose", note: "no-room", need: roomNeeded(kept, copy), free: free ?? 0 });
      return;
    }
    working.current = true;
    writeBringState("joining");
    setPhase({ kind: "reading", readBytes: 0, totalBytes: file.size });
    let result: JoinFileResult;
    try {
      result = await client.joinFile(file, (readBytes, totalBytes) => setPhase({ kind: "reading", readBytes, totalBytes }));
    } catch {
      // The worker ended before it answered: the same as a page closed in the middle. The marker still says "joining", so the next start says that
      // nothing was kept; the backend leaves the empty copy either way (and a copy saved before the join is what loads).
      working.current = false;
      reloadPage();
      return;
    }
    working.current = false;
    if (result.ok) {
      writeBringState(null);
      if (result.history !== "done") {
        const reason = result.historyRefused ? await historyReason(result.historyRefused) : null;
        setPhase(result.history === "arriving" ? { kind: "notes-in", reason } : { kind: "no-history", reason });
        return;
      }
      setPhase({ kind: "done", textOnly: result.historyScope === "body", leftOut: result.historyLeftOut, refill });
      // the screen stays when it has more to say than "here" (what of the earlier versions was left out); otherwise it opens the notes by itself
      if (result.historyScope !== "body" && result.historyLeftOut === 0) setTimeout(reloadPage, 3500);
      return;
    }
    // THE ONE GATE: the database in memory is what the next load has only when the worker says it stored it (`kept`). Not kept (the
    // browser refused the write, keeps nothing, or the worker gave no answer), the screen says what the next load has: the copy before this file (empty, or the
    // notes as they were). Never asked of the database in memory, whatever the answer was: a refusal can come after the notes are in it.
    if (!result.kept) {
      writeBringState(notesHere ? null : "pending");
      setPhase({ kind: "failed", message: result.status === 0 ? await refusalMessage(result) : notKeptWords(result.detail), empty: !notesHere, notesHere });
      return;
    }
    // Kept: what the screen says is what that database holds, asked again, not a guess from the refusal (a device whose notes are here is answered as such).
    const now = joinedDevicePhase(await reads.workspace.snapshotReadiness().catch((): SnapshotReadiness | null => null), result.error ? await historyReason(result.error) : null);
    if (now) {
      writeBringState(null);
      setPhase(now.kind === "done" ? { ...now, refill } : now);
      return;
    }
    // what loads next is what is saved: the empty copy, or (notes here) the copy as it was before this file
    writeBringState(notesHere ? null : "pending"); // an empty copy again: the next start is a plain "bring notes" screen, not "interrupted"
    if (result.error === "join_not_empty") {
      // Ask the backend what it found, with the same judgement it just refused with (counts, never text).
      const found = await reads.workspace.snapshotReadiness().catch((): SnapshotReadiness | null => null);
      if (isNotEmpty(found)) { setPhase({ kind: "make-room", holds: found.holds }); return; }
    }
    // Every way out of a failure starts again from what is saved (a reload).
    if (notesHere) {
      setPhase({ kind: "failed", message: await refusalMessage(result), empty: false, notesHere: true });
      return;
    }
    setPhase({ kind: "failed", message: await refusalMessage(result), empty: joinGaveUp(result.error), anotherFile: needsAnotherFile(result.error) });
  }

  const takeRef = useRef(take);
  useEffect(() => { takeRef.current = take; });

  async function stopWaiting() {
    if (!(await confirmDialog(t("Stop waiting for the earlier versions? Your notes stay as they are. The earlier versions that have arrived so far are removed from this device; the other device still has all of them, and a file from it can bring them in later. Until then this device can't make a file for another one."), { confirmLabel: t("Stop waiting") }))) return;
    try {
      await deviceFileHistory.stopWaiting();
      setPhase({ kind: "stopped" });
    } catch (error) {
      setPhase({ kind: "notes-in", reason: phase.kind === "notes-in" ? phase.reason : null, failed: writeErrors.requestMessage(error, t("That did not work. Try again.")) });
    }
  }

  if (!ready) return <main className="browser-app-status bring-notes"><p>{t("Opening Onden…")}</p></main>;
  return (
    <main className="browser-app-status bring-notes" aria-busy={phase.kind === "reading"}>
      <div className="bring-notes-card">
        <h1>{phase.kind === "done" || phase.kind === "stopped" ? t("Your notes are here") : phase.kind === "notes-in" ? t("Your notes are here, their earlier versions are not all here") : phase.kind === "no-history" ? t("This device has no earlier versions") : phase.kind === "failed" ? (phase.notesHere ? t("What the file brought was not kept") : t("The notes were not brought over")) : t("Bring notes from another device")}</h1>
        {phase.kind === "checking" && <p>{t("Opening Onden…")}</p>}

        {phase.kind === "make-room" && (
          <>
            <p>{holdsSummary(phase.holds)
              ? t("This device already has content of its own: {what}. Choose the file from your other device: it is read and checked first, and nothing here is erased until you confirm.", { what: holdsSummary(phase.holds) ?? "" })
              : t("This device has been used for more than notes. Choose the file from your other device: it is read and checked first, and nothing here is erased until you confirm.")}</p>
            <p>{t("It is a copy: afterwards the two devices do not update each other. Nothing is uploaded anywhere; the file is read on this device.")}</p>
            <p className="bring-notes-fine">{t("Pictures and files added to notes are not in the file yet.")}</p>
            {phase.refused && <><FieldError>{phase.refused}</FieldError><p role="status">{t("Nothing on this device was changed.")}</p></>}
            <FileInput ref={fileInput} hidden aria-label={t("The file from your other device")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void checkThenErase(file, phase.holds); }} />
            <div className="browser-app-status-actions">
              <Button type="button" onClick={() => fileInput.current?.click()}>{t("Choose the file from your other device…")}</Button>
              <Button type="button" variant="secondary" onClick={() => void leave()}>{t("Keep this device as it is")}</Button>
            </div>
          </>
        )}

        {phase.kind === "checking-file" && (
          <>
            <p role="status">{t("Checking the file… nothing on this device has changed.")}</p>
            <progress aria-label={t("Checking the file")} max={phase.totalBytes || 1} value={phase.readBytes} />
          </>
        )}

        {phase.kind === "choose" && (
          <>
            {phase.note === "interrupted" && <p className="bring-notes-bad" role="status">{t("Last time the notes were not all brought over. Nothing was kept: this device is empty and can try again.")}</p>}
            {phase.note === "wrong-file" && <FieldError>{t("That is not a file made on your other device. Choose the file you made there, under Settings › Data and backup.")}</FieldError>}
            {phase.note === "no-room" && <FieldError>{noRoomWords(phase.need ?? 0, phase.free ?? 0)}</FieldError>}
            <p>{t("On your other device open Settings › Data and backup › Take your notes to another device, make the file, carry it here and choose it below. This device will then have the same notes.")}</p>
            <p>{t("It is a copy: afterwards the two devices do not update each other. Nothing is uploaded anywhere; the file is read on this device.")}</p>
            <p className="bring-notes-fine">{t("Pictures and files added to notes are not in the file yet.")}</p>
            {storage?.keeper === "android-webview" && <p className="bring-notes-fine">{t("When this device runs low on space, the system may clear the notes kept in this app. Once the notes are here, download a backup.")}</p>}
            {storage?.keeper === "browser" && storage.persistent === false && <p className="bring-notes-fine">{t("It is not promised that the notes stay when space runs low. Once the notes are here, download a backup.")}</p>}
            <FileInput ref={fileInput} hidden aria-label={t("The file from your other device")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void take(file); }} />
            <Button type="button" onClick={() => fileInput.current?.click()}>{t("Choose the file from your other device…")}</Button>
            <Button type="button" variant="secondary" onClick={() => void leave()}>{t("Use this device on its own")}</Button>
          </>
        )}

        {phase.kind === "reading" && (
          <>
            <p role="status">{phase.totalBytes > 0 && phase.readBytes >= phase.totalBytes
              ? t("The whole file is read. Putting your notes in order… this can take a moment.")
              : t("Bringing your notes in… {percent}% of the file read ({read} of {total}).", { percent: phase.totalBytes ? Math.floor((phase.readBytes / phase.totalBytes) * 100) : 0, read: sizeLabel(phase.readBytes), total: sizeLabel(phase.totalBytes) })}</p>
            <progress aria-label={t("Bringing your notes in")} max={phase.totalBytes || 1} value={phase.readBytes} />
            <p className="bring-notes-fine">{t("Keep this page open. If it closes before the end, nothing is kept and you start again. Nothing can be changed here until it is done.")}</p>
          </>
        )}

        {phase.kind === "notes-in" && (
          <>
            <p role="status">{t("All your notes came over and you can use them. Their earlier versions did not all come: this device does not yet have every earlier version your other device has.")}</p>
            {phase.reason && <FieldError>{phase.reason}</FieldError>}
            {phase.failed && <FieldError>{phase.failed}</FieldError>}
            <p>{t("Choose the same file again to bring in the rest: what is already here is not written again. Or stop waiting for them: your notes stay.")}</p>
            <p className="bring-notes-fine">{t("Until the earlier versions are all here, a file for another device cannot be made from this one.")}</p>
            <FileInput ref={fileInput} hidden aria-label={t("The file from your other device")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void take(file); }} />
            <div className="browser-app-status-actions">
              <Button type="button" onClick={() => fileInput.current?.click()}>{t("Choose the same file again…")}</Button>
              <Button type="button" variant="secondary" onClick={() => void stopWaiting()}>{t("Stop waiting for the earlier versions")}</Button>
              <Button type="button" variant="secondary" onClick={reloadPage}>{t("Open my notes")}</Button>
            </div>
          </>
        )}

        {phase.kind === "stopped" && (
          <>
            <p role="status">{t("This device no longer waits for the earlier versions. Your notes are here; their earlier versions are on your other device.")}</p>
            <p className="bring-notes-fine">{t("Until they are brought in, a file for another device cannot be made from this one: it would carry notes without their history.")}</p>
            <Button type="button" onClick={reloadPage}>{t("Open my notes")}</Button>
          </>
        )}

        {phase.kind === "no-history" && (
          <>
            <p role="status">{t("Your notes are here, but this device has none of their earlier versions.")}</p>
            {phase.reason && <FieldError>{phase.reason}</FieldError>}
            <p>{t("On the device the notes came from, open Settings › Data and backup › Take your notes to another device, make a file and choose it here. Only the earlier versions are taken from it: your notes here are not changed.")}</p>
            <p className="bring-notes-fine">{t("Until they are brought in, a file for another device cannot be made from this one: it would carry notes without their history.")}</p>
            <FileInput ref={fileInput} hidden aria-label={t("The file from your other device")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void take(file); }} />
            <div className="browser-app-status-actions">
              <Button type="button" onClick={() => fileInput.current?.click()}>{t("Choose the file from your other device…")}</Button>
              <Button type="button" variant="secondary" onClick={reloadPage}>{t("Open my notes")}</Button>
            </div>
          </>
        )}

        {phase.kind === "done" && (
          <>
            <p role="status">{phase.refill
              ? t("The earlier versions of your notes are here now. Your notes themselves were not changed.")
              : t("This device now has everything up to the moment the file was made, with the notes' earlier versions. The two devices do not update each other yet.")}</p>
            {phase.textOnly && <p>{t("The earlier versions of handwriting were left out: this device keeps only the earlier versions of text when the handwriting's take too much room, and a device that kept only those passes on only those. The earlier versions of your text are here.")}</p>}
            {phase.leftOut > 0 && <p>{t("{count} earlier versions were not complete on your other device, so they were not brought.", { count: phase.leftOut })}</p>}
            {!phase.refill && <p>{t("From now on, what you write on either device stays only on that device, until the two can exchange changes.")}</p>}
            <Button type="button" onClick={reloadPage}>{t("Open my notes")}</Button>
          </>
        )}

        {phase.kind === "failed" && (
          <>
            <FieldError>{phase.message}</FieldError>
            {phase.empty && <p>{t("Nothing was kept: this device is empty again.")}</p>}
            {phase.notesHere && <p>{t("Your notes are as they were before this file.")}</p>}
            <div className="browser-app-status-actions">
              {/* a file of another version is refused every time: the way on is another file, not the same again */}
              <Button type="button" onClick={reloadPage}>{phase.anotherFile ? t("Choose another file") : t("Try again")}</Button>
              <Button type="button" variant="secondary" onClick={() => { writeBringState(null); reloadPage(); }}>{t("Use this device on its own")}</Button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
