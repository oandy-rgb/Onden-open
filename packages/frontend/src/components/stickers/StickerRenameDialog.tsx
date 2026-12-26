// 改名 for the sticker just saved, opened from its notice (lib/stickerPanelRequest renameSticker). Loaded on first use.
import { stickerWriter } from "../../lib/data";
import type { StickerRename } from "../../lib/stickerPanelRequest";
import StickerEditDialog from "./StickerEditDialog";

export default function StickerRenameDialog({ sticker, onClose }: { sticker: StickerRename; onClose: () => void }) {
  return (
    <StickerEditDialog
      edit={{ field: "name", initial: sticker.name }} count={1} onClose={onClose}
      onSubmit={async (name) => { await stickerWriter.rename(sticker.id, name); }}
    />
  );
}
