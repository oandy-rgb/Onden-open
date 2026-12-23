// 改名 / 搬到別集 for one sticker or several (the panel's long-press / right-click menu and its 「選取」 mode). It closes only when the write is
// confirmed (by the server, or kept by the write queue for later); a refused or failed write keeps what was typed (the data layer has said why).
import { useState, type FormEvent } from "react";
import { STICKER_LIMITS, stickerNameLength } from "@onden/markdown/ink";
import { useT } from "../../lib/i18n";
import { untitledTitle } from "../../lib/noteLabel";
import { Modal, Pressable, TextField } from "../ui";
import StickerFormFooter from "./StickerFormFooter";

export type StickerEdit = { field: "name"; initial: string } | { field: "set"; initial: string; /** The sets there already are, offered as one press each. */ sets: string[] };

type Props = {
  edit: StickerEdit;
  /** How many stickers it applies to (the title says 「3 張貼紙」 for several). */
  count: number;
  /** Writes the new value; resolves when it is confirmed, throws when it is not. */
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
};

export default function StickerEditDialog({ edit, count, onSubmit, onClose }: Props) {
  const t = useT();
  const [value, setValue] = useState(edit.initial);
  const [busy, setBusy] = useState(false);
  const tooLong = stickerNameLength(value.trim()) > STICKER_LIMITS.nameChars;
  const title = edit.field === "name" ? t("Rename sticker") : count > 1 ? t("Move {n} stickers to…", { n: count }) : t("Move to another set");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || tooLong) return;
    setBusy(true);
    try { await onSubmit(value); onClose(); } catch { setBusy(false); }
  };

  return (
    <Modal label={title} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <form className="confirm-dialog ui-surface--modal" data-testid="sticker-edit-dialog" onSubmit={(e) => void submit(e)}>
        <h3 className="confirm-dialog-title">{title}</h3>
        <label className="confirm-dialog-message sticker-field">
          <span>{edit.field === "name" ? t("Name") : t("Sticker set")}</span>
          <TextField value={value} placeholder={edit.field === "name" ? untitledTitle() : t("Unsorted")} onChange={(e) => setValue(e.target.value)} disabled={busy} data-sticker-edit-field />
        </label>
        {edit.field === "set" && edit.sets.length > 0 && (
          <div className="sticker-set-choices" role="group" aria-label={t("Sets you have")}>
            {edit.sets.map((name) => <Pressable key={name} type="button" className="sticker-set-choice" disabled={busy} onClick={() => setValue(name)}>{name}</Pressable>)}
          </div>
        )}
        <StickerFormFooter tooLong={tooLong} busy={busy} onCancel={onClose} />
      </form>
    </Modal>
  );
}
