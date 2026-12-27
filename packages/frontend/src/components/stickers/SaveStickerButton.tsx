// The 「存成貼紙」 button beside 「複製」 on a selection frame (the bar under a handwriting page's frame, under a board's ink selection). One tap saves
// what the frame holds (`take`, as the copy would) into the set used last under an automatic name; the notice offers 改名. No dialog in the way.
// 「已存成貼紙」 is said only once the server has it; offline it says it will be saved (the write queue keeps it), never "saved".
import { useState } from "react";
import { readStickerArt } from "@onden/markdown/ink";
import { addToast } from "../../lib/appStore";
import { savedFor, stickerWriter, writeAckMessage, type StickerDraft } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { stickerContentOf, type InkClip, type PageClipLayers } from "../../lib/ink";
import { dateTimeId } from "../../lib/localDate";
import { renameSticker } from "../../lib/stickerPanelRequest";
import { lastStickerSet } from "../../lib/stickerRecent";
import { Pressable } from "../ui";

type Props = {
  /** What the frame holds now (null: nothing, the caller has said so). */
  take: () => { ink: InkClip | null; layers?: PageClipLayers | null } | null;
  disabled?: boolean;
  /** The look of the bar it sits in (its buttons are words). */
  className: string;
};

export default function SaveStickerButton({ take, disabled, className }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const clip = take();
    if (!clip) return;
    // A built-in is a drawing a sticker of one's own cannot hold (its content is handwriting and pictures): say so instead of dropping it quietly.
    const hasBuiltin = clip.layers?.images.some((image) => image.art && readStickerArt(image.art)?.svg) ?? false;
    const content = stickerContentOf(clip);
    if (!content) { if (hasBuiltin) addToast(t("Built-in stickers are already in the Built-in tab."), "info"); return; }
    setBusy(true);
    const name = t("Sticker {when}", { when: dateTimeId(new Date()).slice(5) });
    try {
      const result = await stickerWriter.save({ name, setName: lastStickerSet(), content: content as StickerDraft["content"] });
      const id = result.status === "accepted" ? result.value.sticker.id : null;
      if (hasBuiltin) addToast(t("Built-in stickers in the selection were left out."), "info");
      addToast(
        writeAckMessage(result, t("Saved as a sticker."), t("It will be saved as a sticker once you are online.")),
        savedFor(result) ? "success" : "info",
        id ? { label: t("Change name"), onClick: () => renameSticker({ id, name }) } : undefined,
      );
    } catch {
      // the data layer has said why; the frame stays, so it can be pressed again
    } finally {
      setBusy(false);
    }
  };
  return <Pressable type="button" className={className} data-save-sticker disabled={disabled || busy} onClick={() => void save()}>{t("Save as sticker")}</Pressable>;
}
