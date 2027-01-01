import { shouldUrgeHomeScreen } from "../lib/browserAppInstall";
import { homeScreenEnv } from "../lib/browserNetwork";
import { Suspense, useEffect, useState } from "react";
import type { BridgeSaveState } from "@onden/markdown";
import { confirmDialog } from "../components/ConfirmDialog";
import { Button, Modal } from "../components/ui";
import { addToast } from "../lib/appStore";
import { reloadPage } from "../lib/api";
import { t } from "../lib/i18n";
import { announceDownload, eraseBrowserCopy, readBrowserAppState, removeSampleNotes, switchBrowserCopy } from "../lib/browserAppBridge";
import {
  backupDue, trialBackupFileName, backupFolderName, canBackupToFolder, chooseBackupFolder, makeBackupBlob, noteBackupMade,
  noteFirstSeen, noteSave, readBackupHabit, writeBackupToFolder, type BackupHabit,
} from "../lib/browserAppBackup";
import { recordIssue } from "../lib/browserAppDiagnostics";
import { downloadBlob } from "../lib/download";
import { markNotesKeptWhenPersonal } from "../lib/browserAppDataMark";
import { openSettings } from "../lib/settingsRequest";
import { requestPersistentStorage, storageNotYetKnown, storageStatus, type StorageStatus } from "../lib/storagePersist";
import type { BrowserOtherCopy, WorkerClient } from "../lib/browserAppWorker";
import type { MediaServing } from "../lib/browserAppMedia";
import { lazyWithReload } from "../lib/lazyWithReload";
import { setLocalOnlyStatus, thisPlace } from "../lib/localOnlyStatus";
import KeptProgramLine from "./KeptProgramLine";
import "./TrialNotice.css";

const TrialHelp = lazyWithReload(() => import("./TrialHelp"), { floats: true });
const BringEntry = lazyWithReload(() => import("./BringEntry"), { floats: true });

/** "Saved a moment ago" in the person's words; the exact seconds do not matter to them. */
function savedLine(state: BridgeSaveState | null): string {
  if (!state) return t("Starting…");
  if (state.damage) return t("The notes in {place} may be damaged. Nothing more is saved over the last copy kept here.", { place: thisPlace() });
  if (state.store === "none") return t("There is no place here to keep your notes. Nothing is kept once you close it: download a backup.");
  if (state.failed) return t("Your latest changes could not be saved in {place} (it may be full). Download a backup now.", { place: thisPlace() });
  if (state.unsaved) return t("Saving your latest changes in {place}…", { place: thisPlace() });
  return t("Everything is saved in {place}.", { place: thisPlace() });
}

/** The short line where the app shows its save status (account menu, phone menu): calm, or what to act on. */
function statusLine(state: BridgeSaveState | null): string {
  if (state?.damage) return t("Only in {place} · may be damaged", { place: thisPlace() });
  if (state?.unsaved) return t("Only in {place} · saving…", { place: thisPlace() });
  return t("Only in {place} · saved", { place: thisPlace() });
}
function troubleLine(state: BridgeSaveState | null, due: ReturnType<typeof backupDue>): string | null {
  if (state?.damage) return t("The notes here may be damaged · see what to do");
  if (state?.store === "none") return t("Nothing can be kept here · download a backup");
  if (state?.failed) return t("Not saved in {place} · download a backup", { place: thisPlace() });
  if (due.due) return t("Time to download a backup");
  return null;
}

function storageLine(storage: StorageStatus): string {
  if (storage.keeper === "android-webview") return t("When this device runs low on space, the system may clear the notes kept in this app. Back up to be safe.");
  if (storage.persistent === true) return t("The browser agreed to keep this site's data, even when space runs low.");
  if (storage.persistent === false) return t("The browser has not agreed to keep this site's data when space runs low. Back up to be safe.");
  return t("This browser does not say whether it will keep this site's data. Back up to be safe.");
}

function backupLine(habit: BackupHabit, due: ReturnType<typeof backupDue>): string {
  if (habit.lastBackupAt === null) return t("You have not made a backup yet.");
  return due.daysSince === 0 ? t("Last backup: today.") : t("Last backup: {n} days ago.", { n: due.daysSince ?? 0 });
}

/** Changes an older version logged (backend browser/notesHome.ts `unsureOfCopy`, `forOtherCopy`): what the person is told about them. */
function oldChangeLines(unsureOfCopy: number, forOtherCopy: number): string[] {
  const lines: string[] = [];
  if (unsureOfCopy > 0) lines.push(t("{n} earlier change(s) were applied to these notes, but they may have been made to another copy of notes in {place}, which cannot be opened now. They are kept for it too.", { n: unsureOfCopy, place: thisPlace() }));
  if (forOtherCopy > 0) lines.push(t("{n} earlier change(s) are kept for the other copy of notes in {place}: they are applied to it when you open it.", { n: forOtherCopy, place: thisPlace() }));
  return lines;
}

export default function TrialNotice({ client, recovered, upgraded, media, notesLost, otherCopy = "none", unsureOfCopy = 0, forOtherCopy = 0 }: { client: WorkerClient; recovered: number; upgraded: number; media: MediaServing; notesLost: boolean; otherCopy?: BrowserOtherCopy; unsureOfCopy?: number; forOtherCopy?: number }) {
  const [open, setOpen] = useState(false);
  const [lostNotice, setLostNotice] = useState(notesLost);
  const [save, setSave] = useState<BridgeSaveState | null>(client.lastSaveState());
  const [samples, setSamples] = useState(0);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);
  const [bringOpen, setBringOpen] = useState(false);
  /** "Start over" could not erase: this page's saving has stopped, so it says so and only reopens. */
  const [eraseFailed, setEraseFailed] = useState(false);
  const [habit, setHabit] = useState<BackupHabit>(readBackupHabit);
  const [storage, setStorage] = useState<StorageStatus>(storageNotYetKnown);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderNeedsTap, setFolderNeedsTap] = useState(false);
  /** A damage check found something (worker integrityWatch.ts): said once per page, in its own dialog. */
  const [damageNotice, setDamageNotice] = useState(false);
  const refreshHabit = () => setHabit(readBackupHabit());

  // Once at start: say what the start did to the saved copy, and start the "never backed up" clock. The very first
  // visit also says, once, where the notes live and where to find this (owner, 2026-11-02: no standing badge).
  useEffect(() => {
    if (readBackupHabit().firstSeenAt === null) addToast(t("The local edition keeps your notes only in {place}. Your avatar at the top has backup and help.", { place: thisPlace() }), "info");
    noteFirstSeen(Date.now());
    refreshHabit();
    if (upgraded > 0) addToast(t("Your notes were brought up to date for this new version."), "success");
    if (recovered > 0) addToast(t("Your last {n} change(s) from before you left were saved.", { n: recovered }), "success");
    if (otherCopy === "readable") addToast(t("There is a second copy of notes in {place}. Your avatar at the top can open it.", { place: thisPlace() }), "info");
    for (const line of oldChangeLines(unsureOfCopy, forOtherCopy)) addToast(line, "info");
    void backupFolderName().then(setFolder).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A saved copy that held new changes counts toward the reminder; a failure goes to the report list.
  useEffect(() => client.onSaveState((state) => {
    setSave((previous) => {
      if (state.lastSavedAt !== null && state.lastSavedAt !== previous?.lastSavedAt) { noteSave(); refreshHabit(); void markNotesKeptWhenPersonal(async () => (await readBrowserAppState()).ownNotes); }
      if (state.failed && !previous?.failed) recordIssue("存檔失敗（儲存空間拒絕寫入）");
      if (state.damage && !previous?.damage) { recordIssue("資料檢查發現損壞"); setDamageNotice(true); }
      return state;
    });
  }), [client]);

  const due = backupDue(habit, Date.now());
  // The reminder, once per visit: a toast, plus the attention colour on the button below.
  const [reminded, setReminded] = useState(false);
  useEffect(() => {
    if (!due.due || reminded) return;
    setReminded(true);
    addToast(due.neverBackedUp ? t("You haven't downloaded a backup yet. Your avatar at the top has the backup.") : t("It has been {n} days since your last backup. Your avatar at the top has the backup.", { n: due.daysSince ?? 0 }), "info");
  }, [due.due, due.neverBackedUp, due.daysSince, reminded]);
  // On an iPad or iPhone outside the Home Screen the notes can be cleared while the app stays closed; say so once per visit,
  // whether or not a backup is due (the dialog repeats it with the steps).
  const [urged, setUrged] = useState(false);
  useEffect(() => {
    if (urged || !shouldUrgeHomeScreen(homeScreenEnv())) return;
    setUrged(true);
    addToast(t("Safari may clear these notes after seven days without a visit. Add Onden to the Home Screen to keep them; your avatar at the top has the steps."), "info");
  }, [urged]);

  useEffect(() => {
    if (!open) return;
    void readBrowserAppState().then((state) => setSamples(state.sampleNotes)).catch(() => {});
    void storageStatus().then(setStorage);
  }, [open, save]);

  async function download() {
    setBusy(true);
    try {
      const now = Date.now();
      const name = trialBackupFileName(now);
      downloadBlob(await makeBackupBlob(), name);
      noteBackupMade(now);
      refreshHabit();
      announceDownload(name);
    } catch {
      recordIssue("備份失敗");
      addToast(t("The backup could not be made. Try again."), "error");
    } finally {
      setBusy(false);
    }
  }

  async function backupToFolder(askPermission: boolean) {
    setBusy(true);
    try {
      const now = Date.now();
      const result = await writeBackupToFolder(await makeBackupBlob(), now, askPermission);
      if (result === "saved") {
        noteBackupMade(now);
        refreshHabit();
        setFolderNeedsTap(false);
        addToast(t("Backup saved in the folder."), "success");
      } else {
        setFolderNeedsTap(true);
        addToast(t("Permission to write in that folder is needed again. Press the folder button once more."), "info");
      }
    } catch {
      recordIssue("備份到資料夾失敗");
      addToast(t("The backup could not be made. Try again."), "error");
    } finally {
      setBusy(false);
    }
  }

  async function pickFolder() {
    try {
      if (!(await chooseBackupFolder())) return;
      setFolder(await backupFolderName());
      await backupToFolder(true);
    } catch {
      addToast(t("That folder could not be used. Choose another one."), "error");
    }
  }

  async function keepStorage() {
    const granted = await requestPersistentStorage();
    setStorage(await storageStatus());
    if (granted !== true) addToast(t("That was not allowed. Keep downloading backups."), "info");
  }

  async function clearSamples() {
    const ok = await confirmDialog(t("Remove the sample notes for good? Their tags go to the trash. Notes you wrote yourself stay."), { confirmLabel: t("Remove"), danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      if (!(await removeSampleNotes())) throw new Error("clear failed");
      // A sample that holds the person's own notes stays (and stays counted): say so, and leave the words up long enough to read.
      const left = (await readBrowserAppState()).sampleNotes;
      setSamples(left);
      if (left > 0) addToast(t("Some sample notes stayed, because you have notes or tasks under them (deleted ones count too)."), "info", undefined, { inDialog: true });
      else addToast(t("The sample notes are gone."), "success");
      setTimeout(reloadPage, left > 0 ? 6000 : 600);
    } catch {
      addToast(t("The sample notes could not be removed. Try again."), "error");
    } finally {
      setBusy(false);
    }
  }

  async function startOver() {
    const ok = await confirmDialog(t("Erase all notes in {place} and start again with the sample notes? This cannot be undone.", { place: thisPlace() }), { confirmLabel: t("Erase and start over"), danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await eraseBrowserCopy(client);
    } catch {
      setBusy(false);
      setOpen(false);
      setDamageNotice(false);
      setEraseFailed(true);
      return;
    }
    reloadPage();
  }

  // A copy known to be unreadable is explained first and opened only when asked again.
  const [confirmingOther, setConfirmingOther] = useState(false);
  async function openOtherCopy() {
    setBusy(true);
    try {
      await switchBrowserCopy(client);
    } catch {
      setBusy(false);
      addToast(t("The other copy could not be opened. Nothing was changed; try again."), "error");
      return;
    }
    reloadPage();
  }

  const homeScreen = shouldUrgeHomeScreen(homeScreenEnv());
  const attention = !!save?.damage || save?.failed || save?.store === "none" || due.due || homeScreen;
  // No badge of its own: the app's save line (account menu, phone menu) says where the notes are and opens this;
  // a problem shows on the avatar like any other saving trouble.
  const line = statusLine(save);
  const trouble = troubleLine(save, due);
  useEffect(() => {
    setLocalOnlyStatus({ label: line, trouble, open: () => setOpen(true), bringNotes: () => setBringOpen(true), signsInWithoutPassword: true });
  }, [line, trouble]);
  useEffect(() => () => setLocalOnlyStatus(null), []);
  return (
    <>
      {lostNotice && (
        <Modal label={t("Your notes are gone from {place}", { place: thisPlace() })} onClose={() => setLostNotice(false)}>
          <div className="trial-dialog ui-surface--modal">
            <h3 className="trial-dialog-title">{t("Your notes are gone from {place}", { place: thisPlace() })}</h3>
            <p>{t("Your notes were kept here before, but they are not here now. Clearing the stored data, or the system cleaning up space, does that. What you see now is the sample notes.")}</p>
            <p>{t("If you downloaded a backup, you can put your notes back from it.")}</p>
            <div className="trial-dialog-actions">
              <Button type="button" onClick={() => { setLostNotice(false); openSettings("data"); }}>{t("Restore from a backup")}</Button>
              <Button type="button" variant="secondary" onClick={() => setLostNotice(false)}>{t("Not now")}</Button>
            </div>
          </div>
        </Modal>
      )}
      {eraseFailed && (
        <Modal label={t("Start over")} busy onClose={() => {}}>
          <div className="trial-dialog ui-surface--modal">
            <p role="status">{t("The notes could not be erased. Saving on this page has stopped: reopen it.")}</p>
            <div className="trial-dialog-actions"><Button type="button" onClick={reloadPage}>{t("Reopen")}</Button></div>
          </div>
        </Modal>
      )}
      {damageNotice && save?.damage && (
        <Modal label={t("The notes on this device may be damaged")} onClose={() => setDamageNotice(false)} busy={busy}>
          <div className="trial-dialog ui-surface--modal">
            <h3 className="trial-dialog-title">{t("The notes on this device may be damaged")}</h3>
            {save.damage === "saved-copy-intact" ? (
              <>
                <p>{t("A routine check found damage in the notes this page is using. The last copy kept in {place} was checked and is fine, and nothing will be saved over it. Your changes since then are remembered too.", { place: thisPlace() })}</p>
                <p>{t("Reload the page to go back to that copy; your changes are put back on top.")}</p>
              </>
            ) : (
              <>
                <p>{t("A routine check found damage in the notes this page is using, and the copy kept in {place} has a problem too. To keep it from getting worse, nothing more is saved in {place}.", { place: thisPlace() })}</p>
                <p>{t("Download a backup now. If it cannot be made, choose Start over first, then restore from a backup you downloaded earlier.")}</p>
              </>
            )}
            <div className="trial-dialog-actions">
              {save.damage === "saved-copy-intact" && <Button type="button" onClick={reloadPage} disabled={busy}>{t("Reload")}</Button>}
              <Button type="button" onClick={() => void download()} disabled={busy}>{t("Download a backup")}</Button>
              {save.damage === "saved-copy-damaged" && <Button type="button" variant="secondary" onClick={() => void startOver()} disabled={busy}>{t("Start over")}</Button>}
              <Button type="button" variant="secondary" onClick={() => setDamageNotice(false)}>{t("Not now")}</Button>
            </div>
          </div>
        </Modal>
      )}
      {open && (
        <Modal label={t("Local edition")} onClose={() => setOpen(false)} busy={busy}>
          <div className="trial-dialog ui-surface--modal">
            <h3 className="trial-dialog-title">{t("Local edition: your notes are kept only in {place}", { place: thisPlace() })}</h3>
            <p>{t("There is no server and no account. Your notes exist only in {place}: switching device, or clearing its stored data, makes them disappear. Download a backup of anything you want to keep.", { place: thisPlace() })}</p>
            <p className={`trial-dialog-status${attention ? " trial-dialog-status--attention" : ""}`} role="status">{savedLine(save)}</p>
            <p className="trial-dialog-line">{storageLine(storage)}</p>
            <KeptProgramLine />
            {storage.keeper === "browser" && storage.persistent === false && (
              <Button type="button" variant="secondary" onClick={() => void keepStorage()}>{t("Ask the browser to keep my notes")}</Button>
            )}
            {homeScreen && (
              <p className="trial-dialog-line trial-dialog-status--attention">{t("On an iPad or iPhone, Safari may clear these notes after seven days without opening this page. Add Onden to the Home Screen to prevent that: tap the Share button, then “Add to Home Screen”, and open Onden from there.")}</p>
            )}
            <p className={`trial-dialog-line${due.due ? " trial-dialog-status--attention" : ""}`}>{backupLine(habit, due)}</p>
            {oldChangeLines(unsureOfCopy, forOtherCopy).map((line) => <p key={line} className="trial-dialog-line trial-dialog-status--attention">{line}</p>)}
            {otherCopy !== "none" && (
              <>
                <p className="trial-dialog-line">{otherCopy === "damaged"
                  ? t("There is a second copy of notes in {place}, not the one open now, and it cannot be read. Neither copy is deleted. Start over erases only the one that is open.", { place: thisPlace() })
                  : t("There is a second copy of notes in {place}, not the one open now. Open it to read it or download a backup of it; neither copy is deleted. Start over erases only the one that is open.", { place: thisPlace() })}</p>
                {confirmingOther ? (
                  <>
                    <p className="trial-dialog-line trial-dialog-status--attention">{t("That copy cannot be read. Opening it shows what went wrong, and from there you can come back to this one; neither copy is deleted.")}</p>
                    <Button type="button" variant="secondary" onClick={() => setConfirmingOther(false)} disabled={busy}>{t("Cancel")}</Button>
                    <Button type="button" variant="secondary" onClick={() => void openOtherCopy()} disabled={busy}>{t("Open it anyway")}</Button>
                  </>
                ) : (
                  <Button type="button" variant="secondary" onClick={() => (otherCopy === "damaged" ? setConfirmingOther(true) : void openOtherCopy())} disabled={busy}>{t("Open the other copy")}</Button>
                )}
              </>
            )}
            <div className="trial-dialog-actions">
              <Button type="button" onClick={() => void download()} disabled={busy}>{t("Download a backup")}</Button>
              {canBackupToFolder() && !folder && <Button type="button" variant="secondary" onClick={() => void pickFolder()} disabled={busy}>{t("Back up to a folder…")}</Button>}
              {canBackupToFolder() && folder && (
                <Button type="button" variant="secondary" onClick={() => void backupToFolder(true)} disabled={busy}>
                  {folderNeedsTap ? t("Allow and back up to \"{name}\"", { name: folder }) : t("Back up now to \"{name}\"", { name: folder })}
                </Button>
              )}
              <Button type="button" variant="secondary" onClick={() => { setOpen(false); setHelp(true); }}>{t("Help and report a problem")}</Button>
              {samples > 0 && <Button type="button" variant="secondary" onClick={() => void clearSamples()} disabled={busy}>{t("Remove the sample notes")}</Button>}
              <Button type="button" variant="secondary" onClick={() => void startOver()} disabled={busy}>{t("Start over")}</Button>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>{t("Close")}</Button>
            </div>
            <p className="trial-dialog-note">{t("Not in the local edition: RSS, outside calendars, AI, push reminders, publishing a website.")}</p>
            {media !== "serving" && <p className="trial-dialog-note">{t("The helper that shows uploaded pictures and files could not be set up here, so they will not appear. Your notes are not affected.")}</p>}
          </div>
        </Modal>
      )}
      {bringOpen && <Suspense fallback={null}><BringEntry onClose={() => setBringOpen(false)} /></Suspense>}
      {help && <Suspense fallback={null}><TrialHelp client={client} save={save} media={media} onClose={() => setHelp(false)} /></Suspense>}
    </>
  );
}
