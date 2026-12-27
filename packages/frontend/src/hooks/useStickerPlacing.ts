// A sticker on a handwriting page (PDF pages included): tapped or dragged from the panel it becomes ONE picture on the page, selected so it can be
// dragged at once without changing the pen; 「拆成筆跡」 turns it back into strokes. What a placed sticker is, how it is drawn and where it lands is
// @onden/markdown placedSticker; this hook only connects it to the page's layers, its view and its undo.

import { useCallback, useRef } from "react";
import { mediaRefs, mediaUrl } from "@onden/markdown";
import { canSplitSticker, readStickerArt, splitSticker, stickerPlaceRect, withStickerEdge, type StickerArt } from "@onden/markdown/ink";
import { addToast } from "../lib/appStore";
import { downloadMedia, uploadMedia, writeErrors } from "../lib/data";
import { t } from "../lib/i18n";
import type { InkPageSession, PlaceableSticker } from "../lib/ink";
import { visiblePageRect, type PageImagesController } from "../lib/pageImages";
import type { PageTextController } from "../lib/pageText";
import { rememberStickerEdge, stickerEdgeChosen } from "../lib/stickerRecent";
import { randomUUID } from "../lib/uuid";
import type { EditOrder } from "../lib/editOrder";

/** What it asks of the page book. */
type BookView = {
  mainVisiblePage(): { key: string; view: Box; page: { top: number; bottom: number; left: number; width: number } } | null;
  pageAt(clientX: number, clientY: number): { key: string; element: HTMLElement } | null;
};

type Options = {
  session: Pick<InkPageSession<unknown>, "engineOf">;
  texts: PageTextController | null;
  pics: PageImagesController | null;
  book: () => BookView | null;
  pageSize: (pageKey: string) => { width: number; height: number } | null;
  readOnly: boolean;
  /** The page's undo order: what 「拆成筆跡」 changes is one step of it. */
  order: EditOrder;
};

type Box = { top: number; bottom: number; left: number; right: number };

const within = (p: { x: number; y: number }, box: Box): boolean => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom;

/** What a carried sticker is sized by: the whole view, however little of the page is on screen, so it lands as large as it was carried. */
const carriedView = (view: Box, page: { left: number; width: number }, pageWidth: number) => visiblePageRect(view, { ...page, top: view.top, bottom: view.bottom }, pageWidth);

/** The largest part of `view` beside, above or below `covered`; all of it when they do not meet or almost nothing would be left. */
function clearOf(view: Box, covered: Box): Box {
  if (covered.left >= view.right || covered.right <= view.left || covered.top >= view.bottom || covered.bottom <= view.top) return view;
  const area = (b: Box) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
  const parts = [{ ...view, bottom: covered.top }, { ...view, top: covered.bottom }, { ...view, right: covered.left }, { ...view, left: covered.right }];
  const best = parts.reduce((a, b) => (area(b) > area(a) ? b : a));
  return area(best) > area(view) * 0.2 ? best : view;
}

/** The note's own copy of each picture: a file is read by whoever can read the note that first used it, so a sticker's stays the person's. */
async function copyPictures(art: StickerArt): Promise<StickerArt> {
  const images = [];
  for (const picture of art.images) {
    const extension = /\.[a-z0-9]+$/i.exec(picture.src)?.[0] ?? "";
    const id = mediaRefs(await uploadMedia(await downloadMedia(picture.src), `sticker${extension}`))[0];
    if (!id) throw new Error(t("The upload did not return a file address."));
    images.push({ ...picture, src: mediaUrl(id) });
  }
  return { ...art, images };
}

export function useStickerPlacing(options: Options) {
  const o = useRef(options);
  o.current = options;

  /** `at`: the point of the window a drag was let go at, instead of the middle of what is on screen. `covered`: the panel staying over the page,
   *  which a tapped sticker lands clear of. False when nothing was placed. */
  const place = useCallback(async (sticker: PlaceableSticker, at?: { x: number; y: number }, covered?: Box): Promise<boolean> => {
    const { pics, book, pageSize, readOnly } = o.current;
    const made = sticker.made();
    if (readOnly || !pics || !made) return false;
    const api = book();
    const main = api?.mainVisiblePage();
    // Pages run on under the toolbar and past the window: only the part that can be seen takes a sticker.
    const hit = at && main && within(at, main.view) ? api?.pageAt(at.x, at.y) : null;
    if (at && !hit) { addToast(t("Let go on a page to place the sticker."), "info", undefined, { inDialog: true }); return false; }
    const key = hit?.key ?? main?.key;
    const size = key ? pageSize(key) : null;
    if (!key || !size || !main) return false;

    let art = made.art;
    if (art.images.length > 0) {
      try { art = await copyPictures(art); } catch (error) { writeErrors.report(error, addToast); return false; }
    }
    const rect = hit?.element.getBoundingClientRect();
    const sheet = rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width } : main.page;
    let visible = visiblePageRect(at || !covered ? main.view : clearOf(main.view, covered), sheet, size.width);
    if (at && rect && rect.width > 0) {
      const unit = size.width / rect.width;
      visible = carriedView(main.view, sheet, size.width);
      visible = { ...visible, x: (at.x - rect.left) * unit - visible.w / 2, y: (at.y - rect.top) * unit - visible.h / 2 };
    }
    const added = pics.addImage(key, { ...stickerPlaceRect(art.box, visible, size, at ? [] : pics.images(key)), src: "", alt: sticker.name || t("Sticker"), art, ...(stickerEdgeChosen() ? { fx: withStickerEdge(undefined, true) } : {}) });
    if (!added) { addToast(t("This page cannot take more stickers."), "info", undefined, { inDialog: true }); return false; }
    pics.hold(key, added.id);
    if (made.missing > 0) addToast(t("A picture of this sticker is not on this device yet, so only the rest was placed."), "info");
    return true;
  }, []);

  /** How large a sticker carried onto the page on screen will be there, in screen px. */
  const landingSize = useCallback((art: StickerArt): { w: number; h: number } | null => {
    const main = o.current.book()?.mainVisiblePage();
    const size = main ? o.current.pageSize(main.key) : null;
    if (!main || !size) return null;
    const { w, h } = stickerPlaceRect(art.box, carriedView(main.view, main.page, size.width), size);
    const unit = main.page.width / size.width;
    return { w: w * unit, h: h * unit };
  }, []);

  /** 「拆成筆跡」: the placed sticker becomes strokes, shapes, text boxes (and pictures) where it lies, as one undo step. */
  const split = useCallback((pageKey: string, id: string): void => {
    const { pics, texts, session, readOnly } = o.current;
    const entry = pics?.image(pageKey, id);
    const art = entry?.art ? readStickerArt(entry.art) : null;
    const engine = session.engineOf(pageKey);
    if (readOnly || !pics || !entry || !art || !canSplitSticker(art) || !engine) return;
    if (art.texts.length > 0 && !texts) { addToast(t("This note cannot hold text boxes, so this sticker stays whole."), "info"); return; }
    const flat = splitSticker(entry, art, randomUUID);
    if (flat.pictures.length > pics.room(pageKey, false)) { addToast(t("This page cannot take more pictures, so this sticker stays whole."), "info"); return; }
    o.current.order.group(() => {
      if (flat.ink.strokes.length + flat.ink.shapes.length > 0) engine.pasteClip(flat.ink, 0, 0);
      for (const box of flat.texts) texts?.addBox(pageKey, box);
      texts?.commit();
      pics.removeImage(pageKey, id);
      for (const picture of flat.pictures) pics.addImage(pageKey, picture);
    });
    pics.clearSelection();
  }, []);

  /** Turns a placed sticker's white edge on or off, as one undo step, and remembers the choice for the next one placed. */
  const setEdge = useCallback((pageKey: string, id: string, on: boolean): void => {
    const { pics, readOnly } = o.current;
    const entry = pics?.image(pageKey, id);
    if (readOnly || !pics || !entry) return;
    pics.setEffect(pageKey, id, withStickerEdge(entry.fx, on));
    rememberStickerEdge(on);
  }, []);

  return { place, landingSize, split, setEdge };
}
