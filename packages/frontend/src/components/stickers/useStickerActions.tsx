// What can be done with saved stickers, the same wherever they are listed (the panel on a page, Settings › 書寫 › 我的貼紙): the menu of one sticker
// (改名、搬到別集、收藏、刪除; 放回、永久刪除 for a deleted one), the rename / move dialog, and the writes. Each write is followed by the caller's `reload`.
import { useState, type ReactNode } from "react";
import type { Sticker } from "@onden/contract";
import { addToast } from "../../lib/appStore";
import { stickerWriter } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { stickerLabel } from "../../lib/stickerPanelModel";
import { rememberStickerSet } from "../../lib/stickerRecent";
import { confirmDialog } from "../ConfirmDialog";
import { Menu, MenuItem, MenuSeparator, usePopover, type PopoverState } from "../ui";
import StickerEditDialog, { type StickerEdit } from "./StickerEditDialog";
import type { ClientPoint } from "./StickerTile";

type Write = () => Promise<{ status: string }>;
type Dialog = { ids: string[]; edit: StickerEdit };

export function useStickerActions({ reload, setNames, onBatchDone = () => {} }: {
  reload: () => Promise<void>;
  /** The sets there already are, offered when moving. */
  setNames: string[];
  /** A removal, purge, rename or move went through (the panel leaves 「選取」). */
  onBatchDone?: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ sticker: Sticker; at: ClientPoint } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  /** One or more writes, then the list again. A refusal is reported once by the data layer and leaves everything as it was. */
  const run = async (writes: Write[]): Promise<void> => {
    setBusy(true);
    let queued = false;
    try {
      for (const write of writes) queued = (await write()).status !== "accepted" || queued;
    } finally {
      setBusy(false);
      await reload();
    }
    if (queued) addToast(t("It will be saved once you are online."), "info", undefined, { inDialog: true });
  };
  const attempt = async (writes: Write[]): Promise<boolean> => {
    try { await run(writes); return true; } catch { return false; }
  };

  const remove = async (list: Sticker[]) => { if (await attempt(list.map((s) => () => stickerWriter.remove(s.id)))) onBatchDone(); };
  const purge = async (list: Sticker[]) => {
    const sure = await confirmDialog(t("It cannot be brought back. What you already placed on pages stays."), {
      title: list.length > 1 ? t("Delete these stickers for good?") : t("Delete this sticker for good?"), confirmLabel: t("Delete for good"), danger: true,
    });
    if (sure && await attempt(list.map((s) => () => stickerWriter.purge(s.id)))) onBatchDone();
  };
  const submitEdit = async (value: string) => {
    if (!dialog) return;
    const write = dialog.edit.field === "name"
      ? (id: string) => stickerWriter.rename(id, value)
      : (id: string) => stickerWriter.moveToSet(id, value);
    await run(dialog.ids.map((id) => () => write(id)));
    if (dialog.edit.field === "set") rememberStickerSet(value.trim());
    onBatchDone();
  };
  const move = (ids: string[], initial = "") => setDialog({ ids, edit: { field: "set", initial, sets: setNames } });

  const overlays: ReactNode = (
    <>
      {menu && <StickerMenu
        sticker={menu.sticker} at={menu.at} deleted={menu.sticker.deleted_at !== null} busy={busy}
        onClose={() => setMenu(null)}
        onRename={() => setDialog({ ids: [menu.sticker.id], edit: { field: "name", initial: menu.sticker.name } })}
        onMove={() => move([menu.sticker.id], menu.sticker.set_name)}
        onFavourite={() => void attempt([() => stickerWriter.setFavourite(menu.sticker.id, !menu.sticker.favourite)])}
        onDelete={() => void remove([menu.sticker])}
        onPutBack={() => void attempt([() => stickerWriter.putBack(menu.sticker.id)])}
        onPurge={() => void purge([menu.sticker])}
      />}
      {dialog && <StickerEditDialog edit={dialog.edit} count={dialog.ids.length} onSubmit={submitEdit} onClose={() => setDialog(null)} />}
    </>
  );

  return {
    busy,
    /** Writes, then the list again; false when one was refused. */
    attempt,
    remove,
    purge,
    move,
    openMenu: (sticker: Sticker, at: ClientPoint) => setMenu({ sticker, at }),
    /** The menu or a dialog is open: a press in it is not an "outside" press for what is under it. */
    overlayOpen: menu !== null || dialog !== null,
    /** The rename / move dialog is open. */
    dialogOpen: dialog !== null,
    overlays,
  };
}

type MenuProps = {
  sticker: Sticker; at: ClientPoint; deleted: boolean; busy: boolean; onClose: () => void;
  onRename: () => void; onMove: () => void; onFavourite: () => void; onDelete: () => void; onPutBack: () => void; onPurge: () => void;
};

/** The menu of one sticker, at the point it was pressed. */
function StickerMenu({ sticker, at, deleted, busy, onClose, onRename, onMove, onFavourite, onDelete, onPutBack, onPurge }: MenuProps) {
  const t = useT();
  const pop = usePopover<HTMLDivElement>({ open: true, onClose, at });
  return (
    <Menu popover={pop as PopoverState<HTMLElement>} label={stickerLabel(sticker)} className="sticker-menu" sheet={false}>
      {deleted ? (
        <>
          <MenuItem disabled={busy} onSelect={onPutBack}>{t("Put back")}</MenuItem>
          <MenuSeparator />
          <MenuItem danger disabled={busy} onSelect={onPurge}>{t("Delete for good")}</MenuItem>
        </>
      ) : (
        <>
          <MenuItem disabled={busy} onSelect={onRename}>{t("Rename")}</MenuItem>
          <MenuItem disabled={busy} onSelect={onMove}>{t("Move to another set")}</MenuItem>
          <MenuItem disabled={busy} onSelect={onFavourite}>{sticker.favourite ? t("Remove from favourites") : t("Add to favourites")}</MenuItem>
          <MenuSeparator />
          <MenuItem danger disabled={busy} onSelect={onDelete}>{t("Delete")}</MenuItem>
        </>
      )}
    </Menu>
  );
}
