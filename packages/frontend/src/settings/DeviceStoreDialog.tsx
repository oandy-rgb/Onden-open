// 「這台裝置怎麼存筆記？」, opened from this device's row in Settings › My devices (docs/architecture/proposals/device-mode-choice-2026-12-24.md §2, §3, §5):
// change to keeping a copy here, from the server's page. The way back, on the copy, is 「改回連著伺服器…」 (settings/StopKeepingCopy.tsx).
// Going to a copy is refused here, before anything is downloaded: a phone, someone else in the workspace, text not yet saved or sent, or a browser
// that will not promise to keep the data. Nothing is chosen until the notes are there (browserApp/KeepingCopy.tsx).

import { useState } from "react";
import { letGo } from "../lib/data";
import { startOwnCopy } from "../lib/deviceMode";
import { tn, useT } from "../lib/i18n";
import { isPhoneScreen } from "../lib/mediaQuery";
import { requestPersistentStorage } from "../lib/storagePersist";
import { Button, FieldError, Modal } from "../components/ui";
import "./JoinDevicesSetting.css";

/** `may` is the server's answer (GET /api/me/devices `ownCopy`). */
export function DeviceStoreDialog({ may, onClose }: { may: "ready" | "owner_only" | "members"; onClose: () => void }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const blocked = may === "owner_only" ? tr("Only the owner of the workspace can have a device keep its own copy.")
    : may === "members" ? tr("Someone else is in this workspace, so this device cannot keep its own copy.")
    : may === "ready" && isPhoneScreen() ? tr("A phone's browser cannot keep its own copy yet. Use a computer or a tablet first.") : null;

  const keep = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const held = await letGo.heldHere();
      if (held > 0) setProblem(tn("1 change has not been sent yet. Connect to your server, send it, then change.", "{n} changes have not been sent yet. Connect to your server, send them, then change.", held));
      else if (await requestPersistentStorage() !== true) setProblem(tr("This browser did not promise to keep the data and may clear it, so it can only connect to the server here. Add the page to your home screen, or allow it to keep data in the site settings, then try again."));
      else { startOwnCopy(); return; }
    } catch {
      setProblem(tr("This could not be checked right now. Try again in a moment."));
    }
    setBusy(false);
  };

  const title = tr("How should this device keep your notes?");
  return (
    <Modal label={title} busy={busy} onClose={onClose}>
      <div className="join-devices ui-surface--modal">
        <h3 className="join-devices-title">{title}</h3>
        <p>{tr("Connected to the server: uses little space; needs the server to be reliable.")}</p>
        <p>{tr("Keeps its own copy: you can write without the server; no live co-editing, publishing, AI or push; no syncing while others are in the workspace.")}</p>
        {blocked && <p role="status">{blocked}</p>}
        {problem && <FieldError>{problem}</FieldError>}
        <div className="join-devices-actions">
          <Button type="button" onClick={() => void keep()} disabled={busy || blocked !== null}>{tr("Keep a copy here")}</Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{tr("Cancel")}</Button>
        </div>
      </div>
    </Modal>
  );
}
