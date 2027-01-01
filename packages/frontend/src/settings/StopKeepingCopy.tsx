// "Use the server only" on a browser that keeps its own copy (Settings › Join your devices, once joined; docs/architecture/proposals/device-mode-choice-2026-12-24.md
// §3). The order is fixed and any step that does not pass leaves everything as it was: check that the server has everything (lib/data/letGo.ts), say what is
// erased, ask the owner's password of the server, check again while removing this device from the server's list, and only then erase this browser's copy.
//
//   <StopKeepingCopy hubUrl={…} />   // the button on the settings row
//   the default export is the dialog, shown by the shell (lib/stopKeepingRequest.ts) so that it outlives the settings screen
import { useEffect, useState } from "react";
import type { LetGoLeft, LetGoState } from "@onden/markdown/contract";
import { eraseThisBrowserCopy } from "../lib/copyEraser";
import { letGo } from "../lib/data";
import { tn, useT } from "../lib/i18n";
import { ApiError, reloadPage } from "../lib/api";
import { goToServerPage } from "../lib/deviceMode";
import { isChunkLoadError } from "../lib/newVersion";
import { browserRefusalSentence, peerFailureText } from "../lib/peerStatus";
import { ensureWordingFor, serverErrorMessage } from "../lib/serverErrors";
import { askToStopKeeping } from "../lib/stopKeepingRequest";
import { Button, Modal } from "../components/ui";
import { ServerPasswordField } from "./ServerPasswordField";

type Step =
  | { kind: "checking" }
  | { kind: "blocked"; lines: string[] }
  | { kind: "confirm" }
  /** off the server's list, and the browser would not erase the copy. The browser version stopped this page's saving before erasing, so the dialog stays
   *  until the erase is tried again or the page is reopened: nothing may be written here as if it were kept. */
  | { kind: "not-erased" };

export function StopKeepingCopy({ hubUrl }: { hubUrl: string }) {
  const tr = useT();
  return <Button type="button" variant="secondary" onClick={() => askToStopKeeping(hubUrl)}>{tr("Use the server only…")}</Button>;
}

export default function StopKeepingDialog({ hubUrl, onClose }: { hubUrl: string; onClose: () => void }) {
  const tr = useT();
  const [step, setStep] = useState<Step>({ kind: "checking" });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const failure = (error: unknown) => {
    // the code that asks is fetched when first used (lib/data): not having it says nothing about the server
    if (isChunkLoadError(error)) return tr("Part of Onden did not load, so nothing was erased. Try again; if it still does not, reload the page.");
    return (error instanceof ApiError && error.code ? browserRefusalSentence(error.code) : null)
      ?? peerFailureText(error, tr("Your server could not be reached, so nothing was erased. This device goes on working."));
  };

  const leftLines = (left: LetGoLeft) => [
    left.unsent > 0 && tn("1 change has not reached your server yet.", "{n} changes have not reached your server yet.", left.unsent),
    left.versions > 0 && tn("1 earlier version of a note has not reached your server yet.", "{n} earlier versions of notes have not reached your server yet.", left.versions),
    left.attachments > 0 && tn("1 attachment has not been copied yet.", "{n} attachments have not been copied yet.", left.attachments),
    left.differing > 0 && tn("1 attachment differs between this device and your server.", "{n} attachments differ between this device and your server.", left.differing),
  ].filter((line): line is string => line !== false);
  const refusedLine = (code: string) => code === "peer_unreachable"
    ? tr("Your server could not be reached, so nothing was erased. This device goes on working.")
    : browserRefusalSentence(code) ?? serverErrorMessage(code, undefined);
  /** What an answer that is not the one hoped for says on screen. */
  const blocked = async (answer: Extract<LetGoState, { state: "left" | "refused" }>): Promise<Step> => {
    // the answer is no failed request, so nothing has loaded a rarer code's sentence yet
    if (answer.state === "refused") await ensureWordingFor(answer.code);
    return { kind: "blocked", lines: answer.state === "left" ? leftLines(answer.left) : [refusedLine(answer.code)] };
  };
  const heldHere = async (): Promise<Step | null> => await letGo.heldHere() > 0
    ? { kind: "blocked", lines: [tr("This page still holds text that was not saved or was refused. Save or remove it first.")] } : null;

  /** Asks the server, and answers with what the dialog says next. */
  const ask = async (): Promise<Step> => {
    try {
      const held = await heldHere();
      if (held) return held;
      const seen = await letGo.check();
      return seen.state === "ready" || seen.state === "removed" ? { kind: "confirm" } : await blocked(seen);
    } catch (error) { return { kind: "blocked", lines: [failure(error)] }; }
  };
  const again = () => {
    setStep({ kind: "checking" });
    setPassword("");
    setProblem(null);
    void ask().then(setStep);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once, when the dialog opens
  useEffect(() => { void ask().then(setStep); }, []);

  const erase = async () => {
    setBusy(true);
    try {
      await eraseThisBrowserCopy();
      await goToServerPage(hubUrl);
    } catch { setStep({ kind: "not-erased" }); setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      // the password dialog can stay open for a while: what the page holds is asked again
      const held = await heldHere();
      if (held) { setStep(held); return; }
      const done = await letGo.remove(password);
      if (done.state === "removed") { setPassword(""); await erase(); return; }
      if (done.state !== "ready") setStep(await blocked(done));
    } catch (error) { setProblem(failure(error)); } finally { setBusy(false); }
  };

  const title = tr("Use the server only");
  return (
    <Modal label={title} busy={busy || step.kind === "checking" || step.kind === "not-erased"} onClose={onClose}>
      <div className="join-devices ui-surface--modal">
        <h3 className="join-devices-title">{title}</h3>
        {step.kind === "checking" && <p role="status">{tr("Checking that your server has everything…")}</p>}
        {step.kind === "blocked" && (
          <>
            <p>{tr("Nothing was erased.")}</p>
            {step.lines.map((line) => <p key={line} role="status">{line}</p>)}
            <div className="join-devices-actions">
              <Button type="button" onClick={again}>{tr("Check with the server again")}</Button>
              <Button type="button" variant="secondary" onClick={onClose}>{tr("Close")}</Button>
            </div>
          </>
        )}
        {step.kind === "confirm" && (
          <>
            <p>{tr("Your server has everything. This browser's copy of the notes will be erased, and without your server they cannot be opened here.")}</p>
            <ServerPasswordField label={tr("Your password of your server")} value={password} onValue={setPassword} problem={problem} />
            <div className="join-devices-actions">
              <Button type="button" variant="danger" onClick={() => void remove()} disabled={busy || password.length === 0}>{tr("Erase this copy")}</Button>
              <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{tr("Cancel")}</Button>
            </div>
          </>
        )}
        {step.kind === "not-erased" && (
          <>
            <p role="status">{tr("This device is off your server's list, but its copy has not been erased yet.")}</p>
            <p>{tr("Saving on this page has stopped. Try the erase again, or reopen the page.")}</p>
            <div className="join-devices-actions">
              <Button type="button" onClick={() => void erase()} disabled={busy}>{tr("Try again")}</Button>
              <Button type="button" variant="secondary" onClick={() => reloadPage()} disabled={busy}>{tr("Reopen")}</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
