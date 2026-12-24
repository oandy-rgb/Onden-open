import { Copy, Trash2, X } from "lucide-react";
import { useT } from "../../lib/i18n";
import type { InkClip, PageClipLayers } from "../../lib/ink";
import { SaveStickerButton } from "../stickers";
import { Pressable } from "../ui";

/** The bar under a selection's frame: icons with names, 44 px each, none of them looking chosen. 「存成貼紙」 is the
 *  stickers' own button; this bar's CSS draws it as an icon (its words stay as its name). */
export default function SelectionActions({ take, onCopy, onDelete, onCancel }: {
  take: () => { ink: InkClip | null; layers?: PageClipLayers | null } | null;
  onCopy: () => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const icon = (label: string, onClick: () => void, child: React.ReactNode, mark: Record<string, boolean>) => (
    <Pressable type="button" className="ink-region-icon" aria-label={label} title={label} onClick={onClick} {...mark}>{child}</Pressable>
  );
  return (
    <>
      {icon(t("Copy"), onCopy, <Copy size={20} />, { "data-page-copy": true })}
      <SaveStickerButton take={take} className="ink-region-icon ink-region-icon--sticker" />
      {icon(t("Delete"), onDelete, <Trash2 size={20} />, { "data-page-delete": true })}
      {icon(t("Cancel"), onCancel, <X size={20} />, { "data-page-cancel": true })}
    </>
  );
}
