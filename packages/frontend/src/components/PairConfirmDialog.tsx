// The owner's answer to "add this computer to your devices?", on the server's own page: the phone scanned the QR code another computer shows
// (lib/pairLink.ts kept its request id). This asks the server what the request says, asks the owner to TYPE the six digits that computer shows (the page is
// never told them, so it cannot be admitted by pressing a button without looking), and admits it with the owner's password again
// (components/ReconfirmDialog.tsx, purpose admit_node). The server compares the digits and decides everything (backend services/peerAdmission.ts); three
// wrong numbers end the request. A server without the feature answers nothing here and the dialog shows nothing.

import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { peerFailureText } from "../lib/peerStatus";
import { peerPairing, type PairingRequest } from "../lib/data";
import { useT } from "../lib/i18n";
import { forgetPairRequest } from "../lib/pairLink";
import { ReconfirmDialog } from "./ReconfirmDialog";
import { Button, FieldError, Modal, TextField } from "./ui";
import "./PairConfirmDialog.css";

type Step =
  | { kind: "loading" }
  | { kind: "nothing" }
  | { kind: "asking"; request: PairingRequest }
  | { kind: "added"; name: string; rebuilt: boolean }
  | { kind: "gone"; message: string };

/** How long ago the request was made, in whole minutes: an owner sent a link to someone else's request sees that it is not the one they just started. */
function madeAgo(tr: ReturnType<typeof useT>, seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return tr("This request was made just now.");
  return minutes === 1 ? tr("This request was made 1 minute ago.") : tr("This request was made {minutes} minutes ago.", { minutes: String(minutes) });
}

/** The digits of what the owner typed (a space between the two halves, as the computer shows them, is fine). */
const digitsOf = (typed: string) => typed.replace(/\D/g, "");

export default function PairConfirmDialog({ requestId }: { requestId: string }) {
  const tr = useT();
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [typed, setTyped] = useState("");

  useEffect(() => {
    let live = true;
    peerPairing.readRequest(requestId).then(
      (request) => { if (live) setStep(request ? { kind: "asking", request } : { kind: "nothing" }); },
      (error: unknown) => { if (live) setStep({ kind: "gone", message: peerFailureText(error, tr("This could not be checked right now. Try again in a moment.")) }); },
    );
    return () => { live = false; };
  }, [requestId, tr]);

  const close = () => { forgetPairRequest(); setStep({ kind: "nothing" }); };
  if (step.kind === "loading" || step.kind === "nothing") return null;

  if (step.kind === "asking") {
    const { request } = step;
    const code = digitsOf(typed);
    return (
      <ReconfirmDialog
        purpose="admit_node"
        title={tr("Add “{name}” to your devices?", { name: request.name })}
        confirmLabel={tr("Add this device")}
        withoutPassword={false}
        ready={code.length === 6}
        onClose={close}
        onProof={async (ticket) => {
          try {
            const added = await peerPairing.confirm(requestId, code, ticket);
            setStep({ kind: "added", name: added.name, rebuilt: request.rebuilt === true });
          } catch (error) {
            // the request is over (three wrong numbers, it ran out, or it is gone): nothing left to answer here
            if (error instanceof ApiError && (error.code === "peer_request_voided" || error.code === "peer_request_expired" || error.code === "peer_request_unknown")) {
              setStep({ kind: "gone", message: peerFailureText(error, tr("This could not be checked right now. Try again in a moment.")) });
              return;
            }
            // ReconfirmDialog shows an ApiError's message: hand it one worded by the code alone
            throw error instanceof ApiError ? new ApiError(error.status, JSON.stringify({ error: error.code })) : error;
          }
        }}
        explanation={(
          <div className="pair-confirm">
            <p>{tr("Kind: {kind}", { kind: request.kind === "desktop" ? tr("Desktop app") : request.kind === "browser" ? tr("Browser version") : tr("Server") })}</p>
            <p>{madeAgo(tr, request.madeSecondsAgo)}</p>
            <label className="pair-confirm-field">
              <span>{tr("Type the six digits shown on that computer's screen")}</span>
              <TextField className="pair-confirm-code" value={typed} inputMode="numeric" autoComplete="one-time-code" maxLength={7}
                onChange={(event) => setTyped(event.target.value)} />
            </label>
            <p className="pair-confirm-fine">{tr("If you cannot see that computer's screen, do not add it. After three wrong numbers, start again on that computer.")}</p>
            <p>{request.rebuilt
              ? tr("This server was made from that computer's file, so that computer keeps its notes and takes nothing again. Once added, the two update each other.")
              : tr("Once added, that computer can take a copy of all your notes. Attachments are copied after the notes and retried if the connection drops.")}</p>
          </div>
        )}
      />
    );
  }

  return (
    <Modal label={tr("Add a device")} onClose={close}>
      <div className="pair-confirm pair-confirm--box ui-surface--modal">
        <h3 className="pair-confirm-title">{tr("Add a device")}</h3>
        {step.kind === "added"
          ? <p role="status">{step.rebuilt
            ? tr("“{name}” is added. It syncs with this server from now on.", { name: step.name })
            : tr("“{name}” is added. Now, on that computer, press “Take the notes”.", { name: step.name })}</p>
          : <FieldError>{step.message}</FieldError>}
        <div className="pair-confirm-actions"><Button type="button" onClick={close}>{tr("Done")}</Button></div>
      </div>
    </Modal>
  );
}
