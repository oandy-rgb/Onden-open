// 「存成貼紙」: a name and a set for what the selection frame holds (proposal stickers-2026-12-06 §5.5). It closes only once the save is confirmed — by the
// server (「已存成貼紙」) or by the write queue keeping it for later (「連線後會存成貼紙」, never "saved"); a refused or failed save keeps what was typed
// (the data layer reports it once). Loaded when first opened (components/stickers/index.ts).
import { useState, type FormEvent } from "react";
import { STICKER_LIMITS, stickerNameLength } from "@onden/markdown/ink";
import { addToast } from "../../lib/appStore";
import { stickerWriter, type StickerDraft } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { untitledTitle } from "../../lib/noteLabel";
import { Button, Modal, TextField } from "../ui";

type Props = { content: StickerDraft["content"]; onClose: () => void };

export default function SaveStickerDialog({ content, onClose }: Props) {
  const t = useT();
  const [name, setName] = useState("");
  const [setName_, setSetName] = useState("");
  const [busy, setBusy] = useState(false);
  const tooLong = stickerNameLength(name.trim()) > STICKER_LIMITS.nameChars || stickerNameLength(setName_.trim()) > STICKER_LIMITS.nameChars;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || tooLong) return;
    setBusy(true);
    try {
      const result = await stickerWriter.save({ name, setName: setName_, content });
      addToast(result.status === "synced" ? t("Saved as a sticker.") : t("It will be saved as a sticker once you are online."), result.status === "synced" ? "success" : "info");
      onClose();
    } catch {
      setBusy(false); // the data layer has said why; what was typed stays
    }
  };

  return (
    <Modal label={t("Save as sticker")} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <form className="confirm-dialog" data-testid="save-sticker-dialog" onSubmit={(e) => void submit(e)}>
        <h3 className="confirm-dialog-title">{t("Save as sticker")}</h3>
        <label className="confirm-dialog-message sticker-field">
          <span>{t("Name")}</span>
          <TextField value={name} placeholder={untitledTitle()} onChange={(e) => setName(e.target.value)} disabled={busy} data-sticker-name />
        </label>
        <label className="confirm-dialog-message sticker-field">
          <span>{t("Sticker set")}</span>
          <TextField value={setName_} placeholder={t("Unsorted")} onChange={(e) => setSetName(e.target.value)} disabled={busy} data-sticker-set />
        </label>
        {tooLong && <p className="confirm-dialog-message" role="alert">{t("A name can be at most {n} characters.", { n: STICKER_LIMITS.nameChars })}</p>}
        <div className="confirm-dialog-actions">
          <Button variant="secondary" type="button" onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
          <Button variant="primary" type="submit" disabled={busy || tooLong}>{busy ? t("Saving…") : t("Save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
