// The sticker panel (proposal stickers-2026-12-06 §5.1–5.5), opened from the 「貼紙」 button of a handwriting page's or a board's toolbar. On a phone it is a
// bottom sheet (half the screen, or all of it); on a tablet or desktop a panel beside the toolbar. Tabs: 最近用過, 收藏, each set, 最近刪除的貼紙; a search over
// names and set names. A tap places the sticker in the middle of what is on screen and the panel stays open for the next; on a desktop a sticker can also be
// dragged onto the page. A long press or right click opens a menu (改名, 搬到別集, 收藏, 刪除); 「選取」 does the same to several at once.
//
// Placing is the page's own paste of a copy (`onPlace`), so what is placed has no link to the sticker. The list is read from the server when the panel opens
// and after each write; every write goes through lib/data stickerWriter (saved once the server or the write queue has it, the input kept when it fails).
import { useEffect, useMemo, useRef, useState } from "react";
import { decodeSticker } from "@onden/markdown/ink";
import type { Sticker } from "@onden/contract";
import { addToast } from "../../lib/appStore";
import { BREAKPOINT_PX } from "../../lib/mediaQuery";
import { stickerWriter } from "../../lib/data";
import { useT } from "../../lib/i18n";
import type { BoardClip } from "../../lib/boardClipboard";
import { stickerPlaceability, stickerPlacement, type Placeability, type PlaceSurface } from "../../lib/ink";
import { rememberPlacedSticker, useRecentStickers } from "../../lib/stickerRecent";
import { defaultStickerTab, searchStickers, setTabId, stickerLabel, stickersOfTab, stickerTabs, type StickerTabId } from "../../lib/stickerPanelModel";
import { untitledTitle } from "../../lib/noteLabel";
import { closestAtPoint } from "../../lib/pointerDragSession";
import { classNames } from "../../lib/utils";
import { confirmDialog } from "../ConfirmDialog";
import { Button, Menu, MenuItem, MenuSeparator, Popover, SearchField, Sheet, SheetHeader, Tab, TabList, TabPanel, usePopover, type PopoverState } from "../ui";
import StickerEditDialog, { type StickerEdit } from "./StickerEditDialog";
import StickerTile, { type ClientPoint } from "./StickerTile";
import { useStickerLibrary } from "../../hooks/useStickerLibrary";
import "./StickerPanel.css";

/** Place a clip the host asks for by the width of the page it lands on; `at`: where a drag was let go (viewport point), none for a tap. True when something was
 *  placed. The host (usePageClipboard.placeClip, useBoardClipboard.placeClip) knows the page, the panel knows the sticker: neither imports the other's code. */
export type PlaceSticker = (build: (visibleWidth: number) => BoardClip | null, at?: ClientPoint) => boolean;

/** The sticker's content as the clip a page or board pastes, scaled to the page it lands on. */
const clipOf = (raw: unknown) => (visibleWidth: number): BoardClip | null => {
  const placement = stickerPlacement(raw, visibleWidth);
  return placement ? { cards: [], links: [], ink: placement.ink, ...(placement.layers ? { layers: placement.layers } : {}) } : null;
};

type Props = {
  surface: PlaceSurface;
  /** The toolbar button that opened it: the panel sits beside it, and its page's width decides sheet or panel. */
  anchor: HTMLElement | null;
  onClose: () => void;
  onPlace: PlaceSticker;
};

/** A page or board as narrow as a phone's screen gets the bottom sheet, one wider the panel beside the button. Read from the page's own box (not the window's:
 *  a narrow split pane on a desktop is as cramped) when the panel opens, so a tablet turned narrow gets the sheet on its next open. */
const phoneSized = (anchor: HTMLElement | null): boolean => {
  const width = anchor?.closest(".ink-note, .canvas-ink-layer")?.getBoundingClientRect().width ?? 0;
  return width > 0 && width <= BREAKPOINT_PX.phone;
};

type Dialog = { ids: string[]; edit: StickerEdit };

export default function StickerPanel({ surface, anchor, onClose, onPlace }: Props) {
  const t = useT();
  const [phone] = useState(() => phoneSized(anchor));
  // While the menu or a dialog is open, a press in it is not an "outside" press that closes the panel.
  const holdOpen = useRef(false);
  const pop = usePopover<HTMLElement>({ open: !phone, onClose: () => { if (!holdOpen.current) onClose(); }, placement: "bottom-end" });
  pop.anchor.current = anchor;
  const recentValue = useRecentStickers().value;
  const recent = useMemo(() => recentValue ?? [], [recentValue]);
  const { live, deleted, loadError, reload: load } = useStickerLibrary();
  const [tab, setTab] = useState<StickerTabId | null>(null);
  // The tab it opened on stays until the person picks another: placing a sticker makes 最近用過 appear, and the list must not jump to it under their finger.
  const [openedOn, setOpenedOn] = useState<StickerTabId | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState<{ sticker: Sticker; at: ClientPoint } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const tabs = useMemo(() => stickerTabs(live ?? [], deleted, recent), [live, deleted, recent]);
  useEffect(() => { if (live && openedOn === null) setOpenedOn(defaultStickerTab(tabs)); }, [live, openedOn, tabs]);
  const wanted = tab ?? openedOn;
  const shownTab: StickerTabId = wanted && tabs.some((x) => x.id === wanted) ? wanted : defaultStickerTab(tabs);
  const searching = query.trim() !== "";
  const labels = { unnamed: untitledTitle(), unsorted: t("Unsorted") };
  const shown = useMemo(
    () => searching ? searchStickers(live ?? [], query, labels) : stickersOfTab(shownTab, live ?? [], deleted, recent),
    [searching, query, live, deleted, recent, shownTab], // eslint-disable-line react-hooks/exhaustive-deps -- labels follow the locale
  );
  const inDeleted = !searching && shownTab === "deleted";
  const setNames = useMemo(() => [...new Set((live ?? []).map((s) => s.set_name).filter(Boolean))], [live]);

  /** One or more writes, then the list again. A refusal is reported once by the data layer and leaves everything as it was. */
  const run = async (writes: Array<() => Promise<{ status: string }>>): Promise<void> => {
    setBusy(true);
    let queued = false;
    try {
      for (const write of writes) queued = (await write()).status !== "accepted" || queued;
    } finally {
      setBusy(false);
      await load();
    }
    if (queued) addToast(t("It will be saved once you are online."), "info");
  };
  const attempt = async (writes: Array<() => Promise<{ status: string }>>): Promise<boolean> => {
    try { await run(writes); return true; } catch { return false; }
  };

  const blockedWords = (reason: Placeability): string | null => reason === "ok" ? null
    : reason === "needs-newer-version" ? t("This sticker needs a newer Onden.")
      : reason === "only-pictures" ? t("This sticker is only pictures, which cannot be placed yet.")
        : t("A board only takes handwriting, and this sticker has none.");
  const blockedOf = (s: Sticker): string | null => {
    const content = decodeSticker(s.content);
    return content ? blockedWords(stickerPlaceability(content, surface)) : t("This sticker could not be read.");
  };

  const place = (s: Sticker, at?: ClientPoint) => {
    const blocked = blockedOf(s);
    if (blocked) { addToast(blocked, "info"); return; }
    if (!onPlace(clipOf(s.content), at)) return;
    rememberPlacedSticker(s.id);
    if ((decodeSticker(s.content)?.images.length ?? 0) > 0) addToast(t("The pictures in this sticker cannot be placed yet, so only the rest was."), "info");
  };

  const pick = (id: string) => setPicked((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  const stopPicking = () => { setPicking(false); setPicked(new Set()); };
  const pickedStickers = shown.filter((s) => picked.has(s.id));

  const removeAll = async (list: Sticker[]) => { if (await attempt(list.map((s) => () => stickerWriter.remove(s.id)))) stopPicking(); };
  const purge = async (list: Sticker[]) => {
    const sure = await confirmDialog(t("It cannot be brought back. What you already placed on pages stays."), {
      title: list.length > 1 ? t("Delete these stickers for good?") : t("Delete this sticker for good?"), confirmLabel: t("Delete for good"), danger: true,
    });
    if (sure && await attempt(list.map((s) => () => stickerWriter.purge(s.id)))) stopPicking();
  };
  const submitEdit = async (value: string) => {
    if (!dialog) return;
    const write = dialog.edit.field === "name"
      ? (id: string) => stickerWriter.rename(id, value)
      : (id: string) => stickerWriter.moveToSet(id, value);
    await run(dialog.ids.map((id) => () => write(id)));
    stopPicking();
  };

  const body = (
    <div className="sticker-panel" data-sticker-panel data-dragging={dragging || undefined}>
      <SheetHeader
        title={t("Stickers")}
        onClose={onClose}
        actions={<>
          {phone && <Button variant="ghost" onClick={() => setExpanded((on) => !on)} aria-pressed={expanded}>{expanded ? t("Smaller") : t("Fill screen")}</Button>}
          {!inDeleted && (live?.length ?? 0) > 0 && <Button variant="ghost" onClick={() => (picking ? stopPicking() : setPicking(true))} aria-pressed={picking}>{picking ? t("Done selecting") : t("Select")}</Button>}
        </>}
      />
      <SearchField label={t("Search stickers")} placeholder={t("Search stickers")} value={query} onValueChange={setQuery} data-sticker-search />
      {!searching && (
        <TabList label={t("Sticker groups")} className="sticker-tabs">
          {tabs.map((x) => (
            <Tab key={x.id} id={`sticker-tab-${x.id}`} className={classNames("sticker-tab", x.id === shownTab && "sticker-tab--on")} selected={x.id === shownTab} controls="sticker-grid" onClick={() => { setTab(x.id); stopPicking(); }}>
              {x.kind === "recent" ? t("Recent") : x.kind === "favourites" ? t("Favourites") : x.kind === "deleted" ? t("Recently deleted stickers") : x.setName || t("Unsorted")}
            </Tab>
          ))}
        </TabList>
      )}
      <TabPanel id="sticker-grid" labelledBy={searching ? undefined : `sticker-tab-${shownTab}`} className="sticker-body">
        {loadError ? <p className="sticker-note" role="alert">{loadError}</p>
          : !live ? <p className="sticker-note">{t("Loading…")}</p>
            : shown.length === 0 ? (
              <p className="sticker-note" data-sticker-none>
                {searching ? t("No sticker matches.") : live.length === 0 && deleted.length === 0 ? t("No stickers yet. Select an area on a page and press 「Save as sticker」.") : inDeleted ? t("Nothing was deleted.") : t("Nothing here yet.")}
              </p>
            ) : (
              <>
                {inDeleted && <div className="sticker-bar">
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void purge(shown)}>{t("Empty")}</Button>
                </div>}
                {!searching && shownTab.startsWith("set:") && shownTab !== setTabId("") && !picking && <div className="sticker-bar">
                  <Button size="sm" disabled={busy} onClick={() => void removeAll(shown)}>{t("Delete this set")}</Button>
                </div>}
                <div className="sticker-grid">
                  {shown.map((s) => (
                    <StickerTile
                      key={s.id}
                      sticker={s}
                      blocked={inDeleted ? null : blockedOf(s)}
                      picking={picking}
                      picked={picked.has(s.id)}
                      draggable={!phone && !inDeleted && !picking && blockedOf(s) === null}
                      tapMenu={inDeleted}
                      onTap={() => { if (picking) pick(s.id); else place(s); }}
                      onMenu={(at) => setMenu({ sticker: s, at })}
                      onDrop={(at) => { if (!closestAtPoint(at.x, at.y, "[data-sticker-panel]")) place(s, at); }}
                      onDragging={setDragging}
                    />
                  ))}
                </div>
              </>
            )}
      </TabPanel>
      {picking && (
        <div className="sticker-pickbar" role="group" aria-label={t("Selected stickers")}>
          <span className="sticker-pickbar-count" aria-live="polite">{t("{n} selected", { n: pickedStickers.length })}</span>
          <Button size="sm" disabled={busy || pickedStickers.length === 0} onClick={() => setDialog({ ids: pickedStickers.map((s) => s.id), edit: { field: "set", initial: "", sets: setNames } })}>{t("Move to…")}</Button>
          <Button size="sm" variant="danger" disabled={busy || pickedStickers.length === 0} onClick={() => void removeAll(pickedStickers)}>{t("Delete")}</Button>
        </div>
      )}
      {dragging && <p className="sticker-drag-hint" aria-live="polite">{t("Let go on the page to place it.")}</p>}
    </div>
  );

  const stickerMenu = menu && <StickerMenu
    sticker={menu.sticker} at={menu.at} deleted={menu.sticker.deleted_at !== null} busy={busy}
    onClose={() => setMenu(null)}
    onRename={() => setDialog({ ids: [menu.sticker.id], edit: { field: "name", initial: menu.sticker.name } })}
    onMove={() => setDialog({ ids: [menu.sticker.id], edit: { field: "set", initial: menu.sticker.set_name, sets: setNames } })}
    onFavourite={() => void attempt([() => stickerWriter.setFavourite(menu.sticker.id, !menu.sticker.favourite)])}
    onDelete={() => void removeAll([menu.sticker])}
    onPutBack={() => void attempt([() => stickerWriter.putBack(menu.sticker.id)])}
    onPurge={() => void purge([menu.sticker])}
  />;
  const editDialog = dialog && <StickerEditDialog edit={dialog.edit} count={dialog.ids.length} onSubmit={submitEdit} onClose={() => setDialog(null)} />;

  holdOpen.current = menu !== null || dialog !== null;
  return phone ? (
    <>
      <Sheet label={t("Stickers")} desktop="bottom" onClose={onClose} cardClassName={classNames("sticker-sheet", expanded && "sticker-sheet--full")}>{body}</Sheet>
      {stickerMenu}{editDialog}
    </>
  ) : (
    <>
      <Popover popover={pop} label={t("Stickers")} className="sticker-popover">{body}</Popover>
      {stickerMenu}{editDialog}
    </>
  );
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
