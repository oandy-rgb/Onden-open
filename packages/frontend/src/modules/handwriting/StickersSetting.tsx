// Settings › 書寫 › 「我的貼紙」, a page of its own: the person's stickers as a grid of their pictures, under their set's name, and 「最近刪除的貼紙」
// at the bottom. Pressing one opens its menu (改名、搬到別集、刪除; 放回、永久刪除), the same as on a page's sticker panel (components/stickers).
// Needs the server: the list is read when the page opens.
import type { Sticker } from "@onden/contract";
import { SavedStickerTile, useStickerActions } from "../../components/stickers";
import { useStickerLibrary } from "../../hooks/useStickerLibrary";
import { useT } from "../../lib/i18n";
import { stickersOfTab, stickerTabs } from "../../lib/stickerPanelModel";
import "./StickersSetting.css";

export default function StickersSetting() {
  const t = useT();
  const { live, deleted, loadError, reload } = useStickerLibrary();
  // The panel's sets, in the panel's order.
  const sets = stickerTabs(live ?? [], [], []).flatMap((tab) => (tab.kind === "set" ? [{ id: tab.id, setName: tab.setName ?? "" }] : []));
  const { openMenu, overlays } = useStickerActions({ reload, setNames: sets.map((s) => s.setName).filter(Boolean) });

  if (loadError) return <p className="stickers-setting-note" role="alert">{loadError}</p>;
  if (!live) return <p className="stickers-setting-note">{t("Loading…")}</p>;

  const grid = (list: Sticker[], label: string) => (
    <ul className="sticker-grid stickers-setting-grid" aria-label={label}>
      {list.map((s) => (
        <li key={s.id} data-sticker-row={s.deleted_at === null ? "" : undefined} data-sticker-deleted={s.deleted_at === null ? undefined : ""}>
          <SavedStickerTile sticker={s} blocked={null} picking={false} picked={false} draggable={false} tapMenu
            onTap={() => {}} onMenu={(at) => openMenu(s, at)} onDrop={() => {}} onDragging={() => {}} />
        </li>
      ))}
    </ul>
  );
  const setLabel = (name: string) => name || t("Unsorted");

  return (
    <div className="stickers-setting" data-testid="stickers-setting">
      {live.length === 0 && <p className="stickers-setting-note">{t("No stickers yet. Select an area on a handwriting page or board and press 「Save as sticker」.")}</p>}
      {sets.map(({ id, setName }) => (
        <section key={id} className="stickers-setting-set">
          {(sets.length > 1 || setName !== "") && <h4 className="settings-section-title settings-section-title--name phone-small-label">{setLabel(setName)}</h4>}
          {grid(stickersOfTab(id, live, deleted, []), setLabel(setName))}
        </section>
      ))}
      {deleted.length > 0 && (
        <section className="stickers-setting-set">
          <h4 className="settings-section-title phone-small-label">{t("Recently deleted stickers")}</h4>
          {grid(deleted, t("Recently deleted stickers"))}
        </section>
      )}
      {overlays}
    </div>
  );
}
