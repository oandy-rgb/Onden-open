// The sticker panel (proposal stickers-2026-12-06 §5.1–5.5), opened from the 「貼紙」 button of a handwriting page's or a board's toolbar. On a phone it is a
// bottom sheet (half the screen, or all of it), which closes after placing one; on a tablet or desktop a panel beside the toolbar, which stays. Tabs: 最近用過, 收藏, each set, 最近刪除的貼紙; a search over
// names and set names. 內建 holds the pictures that come with the app (lib/builtinStickers, fetched when that tab or a
// search first needs it; no menu, not in 「選取」), and is where someone with no stickers of their own starts. A tap places the sticker in the middle of what is on screen; one can also be
// carried onto the page (a mouse drags it, a finger or pen holds it first), and meanwhile the panel folds into a strip to put it back on. A hold let go in place or a right click opens a menu (改名, 搬到別集, 收藏, 刪除); 「選取」 does the same to several at once.
//
// The panel only says 「place this one」 (`onPlace`): what a placed sticker is belongs to the host (hooks/useStickerPlacing on a page, the board's paste).
// What is placed is a copy with no link to the sticker. The person's list is read from the server when the panel opens
// and after each write; every write goes through lib/data stickerWriter (saved once the server or the write queue has it, the input kept when it fails).
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { decodeSticker, STICKER_LIMITS, type StickerArt } from "@onden/markdown/ink";
import type { Sticker } from "@onden/contract";
import { addToast } from "../../lib/appStore";
import { activeElement } from "../../lib/documentAccess";
import { useImageUpload } from "../../hooks/useImageUpload";
import { BREAKPOINT_PX } from "../../lib/mediaQuery";
import { useT } from "../../lib/i18n";
import type { BoardClip } from "../../lib/boardClipboard";
import { placeableSticker, stickerPlaceability, stickerPlacement, type Placeability, type PlaceableSticker, type PlaceSurface } from "../../lib/ink";
import type { BuiltinSticker } from "../../lib/builtinStickers";
import { useBuiltinStickers } from "../../hooks/useBuiltinStickers";
import { lastStickerSet, rememberPlacedSticker, rememberStickerSet, useRecentStickers } from "../../lib/stickerRecent";
import { takeStickerSetToShow } from "../../lib/stickerPanelRequest";
import { defaultStickerTab, isBuiltinStickerId, recentStickers, searchStickers, setTabId, stickersOfTab, stickerTabs, type StickerTabId } from "../../lib/stickerPanelModel";
import { untitledTitle } from "../../lib/noteLabel";
import { classNames } from "../../lib/utils";
import { dateTimeId } from "../../lib/localDate";
import { stickerWriter } from "../../lib/data";
import StickerLibraryImport, { useStickerLibraryImport } from "./StickerLibraryImport";
import { Button, FileInput, layerClass, Popover, SearchField, Sheet, SheetHeader, Tab, TabList, TabPanel, TopLayerPortal, usePopover } from "../ui";
import { useStickerActions } from "./useStickerActions";
import StickerTile, { SavedStickerTile, type CarriedOver, type ClientPoint } from "./StickerTile";
import { useStickerLibrary } from "../../hooks/useStickerLibrary";
import "./StickerPanel.css";

/** How the host places a sticker. `build`: it as a clip for a paste, by the width of the page it lands on (a board's way); `at`: where a drag was let go
 *  (viewport point), none for a tap; `covered`: where the panel stays over the page (none on a phone, where it closes). True when something was placed. */
export type PlaceSticker = (build: (visibleWidth: number) => BoardClip | null, at: ClientPoint | undefined, sticker: PlaceableSticker, covered?: DOMRect) => boolean | Promise<boolean>;

/** How large a sticker carried onto the page will be there, in screen px; null when it cannot be said. */
export type LandingSize = (art: StickerArt) => { w: number; h: number } | null;

/** The sticker's content as the clip a page or board pastes, scaled to the page it lands on; `inkOnly`: for a page with no layer for its words. */
const clipOf = (raw: unknown, inkOnly: boolean) => (visibleWidth: number): BoardClip | null => {
  const placement = stickerPlacement(raw, visibleWidth);
  return placement ? { cards: [], links: [], ink: placement.ink, ...(placement.layers && !inkOnly ? { layers: placement.layers } : {}) } : null;
};

type Props = {
  surface: PlaceSurface;
  /** The toolbar button that opened it: the panel sits beside it, and its page's width decides sheet or panel. */
  anchor: HTMLElement | null;
  onClose: () => void;
  onPlace: PlaceSticker;
  landingSize?: LandingSize;
  /** The tab it was on when last closed. */
  tabMemory: MutableRefObject<string | null>;
};

/** A page or board as narrow as a phone's screen gets the bottom sheet, one wider the panel beside the button. Read from the page's own box (not the window's:
 *  a narrow split pane on a desktop is as cramped) when the panel opens, so a tablet turned narrow gets the sheet on its next open. */
const phoneSized = (anchor: HTMLElement | null): boolean => {
  const width = anchor?.closest(".ink-note, .canvas-ink-layer")?.getBoundingClientRect().width ?? 0;
  return width > 0 && width <= BREAKPOINT_PX.phone;
};

/** Picture files a sticker can be made of (the types the server stores one as). */
const PICTURE_TYPES = ".png,.jpg,.jpeg,.webp,.svg";
/** How big a sticker made from a picture file is at most, on its longer side (page units). */
const FILE_STICKER_SIDE = 360;

export default function StickerPanel({ surface, anchor, onClose, onPlace, landingSize, tabMemory }: Props) {
  const t = useT();
  const [phone] = useState(() => phoneSized(anchor));
  // While the menu or a dialog is open, a press in it is not an "outside" press that closes the panel.
  const holdOpen = useRef(false);
  // A sticker being carried: what it is over, and how to put it back (Esc and Back do that instead of closing the panel).
  const [carried, setCarried] = useState<{ over: CarriedOver; cancel: () => void } | null>(null);
  /** The strip it folds into is the panel's edge by the toolbar, clear of the page. */
  const [foldsDown, setFoldsDown] = useState(false);
  const [landing, setLanding] = useState(false);
  const leave = () => { if (carried) carried.cancel(); else if (!holdOpen.current) onClose(); };
  // A press on a picture or sticker of the page is not outside: the panel stays while one is moved.
  const pop = usePopover<HTMLElement>({ open: !phone, onClose: leave, placement: "bottom-end", keepOpenOn: '[data-page-images-part="controls"]' });
  pop.anchor.current = anchor;
  const recentValue = useRecentStickers().value;
  const recent = useMemo(() => recentValue ?? [], [recentValue]);
  const { live, deleted, loadError, reload: load } = useStickerLibrary();
  // An import made elsewhere (Settings) asked for its set to be shown when the panel next opens; else the tab it was on.
  const [tab, setTab] = useState<StickerTabId | null>(() => { const set = takeStickerSetToShow(); return set === null ? tabMemory.current as StickerTabId | null : setTabId(set); });
  // The tab it opened on stays until the person picks another: placing a sticker makes 最近用過 appear, and the list must not jump to it under their finger.
  const [openedOn, setOpenedOn] = useState<StickerTabId | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  // A library file chosen or dropped here opens its preview; after the import the panel shows that set.
  const library = useStickerLibraryImport((set) => { setTab(setTabId(set)); setQuery(""); }, load);

  const tabs = useMemo(() => stickerTabs(live ?? [], deleted, recent), [live, deleted, recent]);
  // With no list to read (no server), it opens on 內建.
  const listed = live !== null || loadError !== null;
  useEffect(() => { if (listed && openedOn === null) setOpenedOn(defaultStickerTab(tabs)); }, [listed, openedOn, tabs]);
  const wanted = tab ?? openedOn;
  const shownTab: StickerTabId = wanted && tabs.some((x) => x.id === wanted) ? wanted : defaultStickerTab(tabs);
  useEffect(() => { if (listed) tabMemory.current = shownTab; }, [listed, shownTab, tabMemory]);
  const searching = query.trim() !== "";
  const labels = { unnamed: untitledTitle(), unsorted: t("Unsorted") };
  const shown = useMemo(
    () => searching ? searchStickers(live ?? [], query, labels) : stickersOfTab(shownTab, live ?? [], deleted, recent),
    [searching, query, live, deleted, recent, shownTab], // eslint-disable-line react-hooks/exhaustive-deps -- labels follow the locale
  );
  const inDeleted = !searching && shownTab === "deleted";
  const inBuiltin = !searching && shownTab === "builtin" && (tab !== null || listed);
  const builtin = useBuiltinStickers(searching || inBuiltin || (shownTab === "recent" && recent.some(isBuiltinStickerId)));
  const found = searching && builtin.module ? builtin.module.searchBuiltinStickers(query) : [];
  // What the grid lists: the person's own, plus built-ins that were found or placed lately.
  const entries: Array<Sticker | BuiltinSticker> = searching ? [...shown, ...found]
    : shownTab === "recent" ? recentStickers<Sticker | BuiltinSticker>([...(live ?? []), ...(builtin.module?.BUILTIN_STICKERS ?? [])], recent)
      : shown;
  const setNames = useMemo(() => [...new Set((live ?? []).map((s) => s.set_name).filter(Boolean))], [live]);

  const blockedWords = (reason: Placeability): string | null => reason === "ok" ? null
    : reason === "needs-newer-version" ? t("This sticker needs a newer Onden.")
      : reason === "needs-ink" ? t("This page only takes handwriting, and this sticker has none.")
      : reason === "only-pictures" ? t("A board cannot hold pictures.")
        : reason === "picture-not-here" ? t("The picture of this sticker is not on this device yet.")
        : t("A board only takes handwriting, and this sticker has none.");
  const builtinBlocked = surface === "board" ? blockedWords("only-pictures") : surface === "ink-only" ? t("This note cannot hold pictures.") : null;
  const blockedOf = (s: Sticker): string | null => {
    const content = decodeSticker(s.content);
    return content ? blockedWords(stickerPlaceability(content, surface)) : t("This sticker could not be read.");
  };

  const send = async (sticker: PlaceableSticker, build: (visibleWidth: number) => BoardClip | null, at?: ClientPoint): Promise<boolean> => {
    if (!await onPlace(build, at, sticker, phone ? undefined : pop.popup.current?.getBoundingClientRect())) return false;
    rememberPlacedSticker(sticker.id);
    if (phone) onClose(); // the sheet covers half the page: out of the way, so what was placed can be seen and dragged
    return true;
  };
  const place = async (s: Sticker, at?: ClientPoint) => {
    const blocked = blockedOf(s);
    // On a phone the panel is a sheet: an answer to a press in it shows now, not after it closes.
    if (blocked) { addToast(blocked, "info", undefined, { inDialog: true }); return; }
    if (!await send(placeableSticker(s), clipOf(s.content, surface === "ink-only"), at)) return;
    // What this surface has no place for is said, never dropped in silence. (A board's paste says so for text boxes itself.)
    const content = decodeSticker(s.content);
    if (surface === "ink-only" && content && content.images.length + content.texts.length > 0) addToast(t("Only the handwriting was placed: this page cannot hold pictures or text boxes."), "info");
    else if (surface === "board" && content && content.images.length > 0) addToast(t("Only the handwriting was placed: a board cannot hold pictures."), "info");
    rememberStickerSet(s.set_name);
  };
  const placeBuiltin = async (s: BuiltinSticker, at?: ClientPoint) => {
    if (builtinBlocked) { addToast(builtinBlocked, "info", undefined, { inDialog: true }); return; }
    await send({ id: s.id, name: t(s.name), made: () => ({ art: s.art, missing: 0 }) }, () => null, at);
  };
  const carry = (over: CarriedOver | null, cancel: () => void) => {
    // The keyboard of the search field would cover the page.
    const field = activeElement();
    if (over && field instanceof HTMLInputElement) field.blur();
    const bar = anchor?.getBoundingClientRect(), box = pop.popup.current?.getBoundingClientRect();
    if (over && bar && box) setFoldsDown(bar.top + bar.bottom > box.top + box.bottom);
    setCarried(over && { over, cancel });
  };
  /** The panel stays out of the way until the sticker is on the page (its pictures may be uploaded first). */
  const drop = async (placing: Promise<unknown>) => {
    setLanding(true);
    try { await placing; } finally { setLanding(false); }
  };

  const stopPicking = () => { setPicking(false); setPicked(new Set()); };
  const { busy, attempt, remove, purge, move, openMenu, overlayOpen, dialogOpen, overlays } = useStickerActions({ reload: load, setNames, onBatchDone: stopPicking });

  const files = useRef<HTMLInputElement>(null);
  const { upload, busy: uploading } = useImageUpload();
  /** 「從圖片做貼紙」: each picture is uploaded and saved as a sticker of its own, into the set on screen (else the one used last). */
  const fromFiles = async (picked: FileList | null) => {
    const chosen = Array.from(picked ?? []);
    if (files.current) files.current.value = "";
    const uploaded = await upload(chosen);
    const set = shownTab.startsWith("set:") ? shownTab.slice("set:".length) : lastStickerSet();
    const writes = uploaded.map((picture) => {
      const { width, height } = picture.natural ?? { width: FILE_STICKER_SIDE, height: FILE_STICKER_SIDE };
      const k = Math.min(1, FILE_STICKER_SIDE / Math.max(width, height));
      const box = { w: Math.max(1, Math.round(width * k)), h: Math.max(1, Math.round(height * k)) };
      const name = Array.from(picture.alt || t("Sticker {when}", { when: dateTimeId(new Date()).slice(5) })).slice(0, STICKER_LIMITS.nameChars).join("");
      return () => stickerWriter.save({ name, setName: set, content: { box, ink: { strokes: [], shapes: [] }, texts: [], images: [{ x: 0, y: 0, ...box, src: picture.src, alt: picture.alt }] } });
    });
    if (writes.length && await attempt(writes)) { rememberStickerSet(set); setTab(setTabId(set)); setQuery(""); }
  };

  const pick = (id: string) => setPicked((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });

  const pickedStickers = shown.filter((s) => picked.has(s.id));


  const ownTile = (s: Sticker) => (
    <SavedStickerTile
      key={s.id}
      sticker={s}
      blocked={inDeleted ? null : blockedOf(s)}
      picking={picking}
      picked={picked.has(s.id)}
      draggable={!inDeleted && !picking && blockedOf(s) === null}
      tapMenu={inDeleted}
      onTap={() => { if (picking) pick(s.id); else void place(s); }}
      onMenu={(at) => openMenu(s, at)}
      landingSize={landingSize}
      onDrop={(at) => void drop(place(s, at))}
      onCarry={carry}
    />
  );
  const builtinTile = (s: BuiltinSticker) => (
    <StickerTile
      key={s.id}
      label={t(s.name)}
      art={s.art}
      blocked={builtinBlocked}
      picking={false}
      picked={false}
      draggable={!picking && !builtinBlocked}
      onTap={() => { if (!picking) void placeBuiltin(s); }}
      landingSize={landingSize}
      onDrop={(at) => void drop(placeBuiltin(s, at))}
      onCarry={carry}
    />
  );

  const away = carried !== null || landing;
  const home = away && <div data-sticker-home className={classNames("sticker-home", phone && `${layerClass.fixed} sticker-home--phone`, carried?.over === "panel" && "sticker-home--over")} aria-live="polite">{landing ? t("Placing…") : t("Bring it back here to cancel")}</div>;
  const body = (
    <div className="sticker-panel" data-sticker-panel {...library.drop.handlers} data-file-over={library.drop.over || undefined}>
      <SheetHeader
        title={t("Stickers")}
        onClose={onClose}
        actions={<>
          {library.button}
          {phone && <Button variant="ghost" onClick={() => setExpanded((on) => !on)} aria-pressed={expanded}>{expanded ? t("Smaller") : t("Fill screen")}</Button>}
          {!inDeleted && !inBuiltin && (live?.length ?? 0) > 0 && <Button variant="ghost" onClick={() => (picking ? stopPicking() : setPicking(true))} aria-pressed={picking}>{picking ? t("Done selecting") : t("Select")}</Button>}
        </>}
      />
      {library.notice}
      <SearchField label={t("Search stickers")} placeholder={t("Search stickers")} value={query} onValueChange={setQuery} data-sticker-search />
      <div className="sticker-bar">
        <Button size="sm" disabled={busy || uploading} onClick={() => files.current?.click()} data-sticker-from-picture>{uploading ? t("Uploading…") : t("Sticker from a picture")}</Button>
        <FileInput ref={files} accept={PICTURE_TYPES} multiple hidden onChange={(e) => void fromFiles(e.target.files)} data-sticker-file />
      </div>
      {!searching && (
        <TabList label={t("Sticker groups")} className="sticker-tabs">
          {tabs.map((x) => (
            <Tab key={x.id} id={`sticker-tab-${x.id}`} className={classNames("sticker-tab", x.id === shownTab && "sticker-tab--on")} selected={x.id === shownTab} controls="sticker-grid" onClick={() => { setTab(x.id); stopPicking(); }}>
              {x.kind === "recent" ? t("Recent") : x.kind === "favourites" ? t("Favourites") : x.kind === "builtin" ? t("Built-in") : x.kind === "deleted" ? t("Recently deleted stickers") : x.setName || t("Unsorted")}
            </Tab>
          ))}
        </TabList>
      )}
      <TabPanel id="sticker-grid" labelledBy={searching ? undefined : `sticker-tab-${shownTab}`} className="sticker-body">
        {inBuiltin ? (
          <>
            {builtin.module ? builtin.module.BUILTIN_GROUPS.map((group) => (
              <section key={group.id} className="sticker-group" aria-label={t(group.name)}>
                <h3 className="sticker-group-name">{t(group.name)}</h3>
                <div className="sticker-grid">{group.stickers.map(builtinTile)}</div>
              </section>
            )) : <p className="sticker-note" role={builtin.failed ? "alert" : undefined}>{builtin.failed ? t("Could not load the built-in stickers.") : t("Loading…")}</p>}
            {live?.length === 0 && <p className="sticker-note" data-sticker-none>{t("No stickers yet. Select an area on a page and press 「Save as sticker」, or import a library.")}</p>}
          </>
        ) : loadError && !(searching && found.length > 0) && !(shownTab === "recent" && entries.length > 0) ? <p className="sticker-note" role="alert">{loadError}</p>
          : !listed || (searching && entries.length === 0 && !builtin.module && !builtin.failed) ? <p className="sticker-note">{t("Loading…")}</p>
            : entries.length === 0 ? (
              <p className="sticker-note" data-sticker-none>
                {searching ? t("No sticker matches.") : live?.length === 0 && deleted.length === 0 ? t("No stickers yet. Select an area on a page and press 「Save as sticker」, or import a library.") : inDeleted ? t("Nothing was deleted.") : t("Nothing here yet.")}
              </p>
            ) : (
              <>
                {inDeleted && <div className="sticker-bar">
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void purge(shown)}>{t("Empty")}</Button>
                </div>}
                <div className="sticker-grid">
                  {entries.map((entry) => ("art" in entry ? builtinTile(entry) : ownTile(entry)))}
                </div>
              </>
            )}
      </TabPanel>
      {/* under the list, outside its scrolling: after the stickers it deletes, and always in sight */}
      {live && !loadError && !searching && shownTab.startsWith("set:") && shownTab !== setTabId("") && shown.length > 0 && !picking && <div className="sticker-bar">
        <Button size="sm" disabled={busy} onClick={() => void remove(shown)}>{t("Delete this set")}</Button>
      </div>}
      {picking && (
        <div className="sticker-pickbar" role="group" aria-label={t("Selected stickers")}>
          <span className="sticker-pickbar-count" aria-live="polite">{t("{n} selected", { n: pickedStickers.length })}</span>
          <Button size="sm" disabled={busy || pickedStickers.length === 0} onClick={() => move(pickedStickers.map((s) => s.id))}>{t("Move to…")}</Button>
          <Button size="sm" variant="danger" disabled={busy || pickedStickers.length === 0} onClick={() => void remove(pickedStickers)}>{t("Delete")}</Button>
        </div>
      )}
      {!phone && home}
    </div>
  );

  holdOpen.current = overlayOpen || library.busy || landing;
  return phone ? (
    <>
      <Sheet label={t("Stickers")} desktop="bottom" onClose={leave} cardClassName={classNames("sticker-sheet", expanded && "sticker-sheet--full", away && "sticker-sheet--folded")}>{body}</Sheet>
      {/* not in the sheet, which is still sliding away when the sticker may already be let go */}
      {home && <TopLayerPortal>{home}</TopLayerPortal>}
      {overlays}<StickerLibraryImport {...library} />
    </>
  ) : (
    <>
      {/* a dialog takes the popover into itself (ui floatingHost), where it would cover the dialog's buttons: out of sight meanwhile */}
      <Popover popover={pop} label={t("Stickers")} className={classNames("sticker-popover", (library.busy || dialogOpen) && "sticker-popover--away", away && (foldsDown ? "sticker-popover--folded sticker-popover--folds-down" : "sticker-popover--folded"))}>{body}</Popover>
      {overlays}<StickerLibraryImport {...library} />
    </>
  );
}
