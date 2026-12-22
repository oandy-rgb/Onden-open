// 手寫頁的複製／貼上（選取工具的框：筆跡＋文字框＋圖片）。和白板是同一份剪貼簿（lib/boardClipboard）：
// 複製放進 BoardClip（沒有卡片，帶 `layers`），白板貼上只取筆跡並提示；白板複製的筆跡也貼得進這裡。
//
// 貼上＝每個部分各走自己的既有寫入：筆跡 `engine.pasteClip`（新 id，跟畫一筆一樣經 session 存檔）、
// 文字框 `addBox`、圖片 `addImage`（控制器各自換新 id、各自存檔）。三份各有自己的復原堆疊，
// 所以貼上記一個「一整次」的步驟：復原／重做一次就把這次貼的三部分一起退回／重做。
// 之後只要做了別的編輯，這個步驟就作廢，復原回到各堆疊自己的順序：貼上（與整次退回／重做）後記下三個堆疊的
// 歷史版本（`historyVersion`），復原前任一個不同（工具列插入、鍵盤刪除、在頁上畫…都會讓它變）就不整次退回；
// 按到頁面時也直接作廢（`forget`），因為別頁的筆跡在另一個堆疊。
// 貼完框留在貼上的範圍上（維持選取）。
//
// 搬移／縮放（`carry`）：拖動框或拉四角放開時，舊框裡的筆跡、文字框、圖片一起走到新框（等比例，
// lib/ink/frameTransform）。各部分一樣各走自己的寫入（筆跡 `transformItems`、文字框 `placeBoxes`、圖片 `placeImages`，
// 各一個復原步驟），再記成同一個「整次」步驟，所以復原一次退回一次搬移；規則同貼上。

import { PaneCommandsActive } from "../lib/paneCommands";
import { useContext, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { InkRegion } from "@onden/markdown/ink";
import { addToast } from "../lib/appStore";
import { heldBoardClip, holdBoardClip, peekBoardClip, type BoardClip } from "../lib/boardClipboard";
import { writeClipboard } from "../lib/clipboard";
import { onDocument } from "../lib/globalEvents";
import { t } from "../lib/i18n";
import {
  extractLayers, isEmptyInkClip, isEmptyLayers, layersInRect, mapImage, mapTextBox, pageClipBounds, placeLayers, shiftIntoView,
  type FrameMap, type InkPageSession,
} from "../lib/ink";
import type { PageImagesController } from "../lib/pageImages";
import { visiblePageBand } from "../lib/pageImages";
import type { PageTextController } from "../lib/pageText";
import { aimedAtBoard } from "./useBoardClipboard";

/** The paste as one undo step. `at`: the three stacks' history versions it is valid at (read after the paste, or after its last undo / redo). */
type Step = { undo: () => void; redo: () => void; at: () => string; atNow: string };

type PageClipboardOptions = {
  session: Pick<InkPageSession<unknown>, "engineOf">;
  texts: PageTextController | null;
  pics: PageImagesController | null;
  /** The page most of the view is over, as the page book reports it (null: none is on screen). */
  mainVisiblePage: () => { key: string; view: { top: number; bottom: number }; page: { top: number; bottom: number; width: number } } | null;
  /** A page's size in units, by key. */
  pageSize: (pageKey: string) => { width: number; height: number } | null;
  /** The page under a point of the window and the point on it in page units (a sticker dragged onto the page); null when no page is there. */
  pageAtPoint?: (x: number, y: number) => { key: string; x: number; y: number } | null;
  readOnly: boolean;
  /** The notebook's element: copy and paste keys count only while focus is in it (or nowhere). */
  panel: RefObject<HTMLElement | null>;
  /** Pasting shows the frame, so the select tool comes on. */
  onPasted: () => void;
};

const inkSteps = (selection: { strokeIds: string[]; shapeIds: string[] }) => selection.strokeIds.length + selection.shapeIds.length;

export function usePageClipboard(options: PageClipboardOptions) {
  const o = useRef(options);
  o.current = options;
  const [frame, setFrame] = useState<InkRegion | null>(null);
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const step = useRef<Step | null>(null);
  const undone = useRef<Step | null>(null);

  /** What the frame holds, as a clip; null (with a hint) when it holds nothing. */
  const clipInFrame = useCallback((): BoardClip | null => {
    const region = frameRef.current;
    const { session, texts, pics } = o.current;
    if (!region) return null;
    const rect = { x1: region.x, y1: region.y, x2: region.x + region.w, y2: region.y + region.h };
    const engine = session.engineOf(region.page);
    const inkSel = engine?.itemsInRect(rect);
    const ink = engine && inkSel ? engine.copyItems(inkSel) : null;
    const contents = { texts: texts?.boxes(region.page) ?? [], images: pics?.images(region.page) ?? [] };
    const layers = extractLayers(contents, layersInRect(contents, rect));
    const clip: BoardClip = { cards: [], links: [], ink: ink && !isEmptyInkClip(ink) ? ink : null, ...(isEmptyLayers(layers) ? {} : { layers }) };
    if (!clip.ink && !clip.layers) { addToast(t("Nothing in the frame to copy."), "info"); return null; }
    return clip;
  }, []);

  /** Copy button / Ctrl+C. `event` present: write into the page's own copy event (no permission prompt). */
  const copy = useCallback((event?: ClipboardEvent): boolean => {
    const clip = clipInFrame();
    if (!clip) return false;
    const text = holdBoardClip(clip);
    if (event?.clipboardData) { event.clipboardData.setData("text/plain", text); event.preventDefault(); }
    else void writeClipboard(text).catch(() => { /* the app's own clipboard still holds it for the paste button */ });
    addToast(t("Copied. Paste it on any handwriting page or board."), "info");
    return true;
  }, [clipInFrame]);

  /** Make an edit that changed `counts` history steps on each stack the one undo / redo step it was. */
  const recordStep = useCallback((pageKey: string, engine: NonNullable<ReturnType<PageClipboardOptions["session"]["engineOf"]>>, counts: { ink: number; text: number; image: number }) => {
    const { session, texts, pics } = o.current;
    const run = (direction: "undo" | "redo") => () => {
      const live = session.engineOf(pageKey);
      if (counts.ink && !live) return;
      for (let i = 0; i < counts.ink; i++) live![direction]();
      for (let i = 0; i < counts.text; i++) texts?.[direction]();
      for (let i = 0; i < counts.image; i++) pics?.[direction]();
    };
    // The engine itself counts: a page whose engine was replaced is not the one edited.
    const at = () => {
      const live = session.engineOf(pageKey);
      return `${live === engine ? live.historyVersion() : "gone"}/${texts?.historyVersion ?? 0}/${pics?.historyVersion ?? 0}`;
    };
    step.current = { undo: run("undo"), redo: run("redo"), at, atNow: at() };
    undone.current = null;
  }, []);

  /** The frame moved or was resized from `from` to `to`: everything it held goes along, as one undo step. */
  const carry = useCallback((from: InkRegion, to: InkRegion): boolean => {
    const { session, texts, pics, pageSize, readOnly } = o.current;
    const size = pageSize(from.page), engine = session.engineOf(from.page);
    if (readOnly || !size || !engine) return false;
    const rect = (r: InkRegion) => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h });
    const map: FrameMap = { from: rect(from), to: rect(to) };
    const contents = { texts: texts?.boxes(from.page) ?? [], images: pics?.images(from.page) ?? [] };
    const held = layersInRect(contents, map.from);
    const inkSel = engine.itemsInRect(map.from);
    const counts = { ink: 0, text: 0, image: 0 };
    if ((inkSel.strokeIds.length > 0 || inkSel.shapeIds.length > 0) && engine.transformItems(inkSel, map)) counts.ink = 1;
    if (texts && held.textIds.length > 0) {
      const before = texts.historyVersion;
      texts.placeBoxes(from.page, held.textIds, (box) => mapTextBox(box, map, size));
      if (texts.historyVersion !== before) counts.text = 1;
    }
    if (pics && held.imageIds.length > 0) {
      const before = pics.historyVersion;
      pics.placeImages(from.page, held.imageIds, (image) => mapImage(image, map, size));
      if (pics.historyVersion !== before) counts.image = 1;
    }
    if (counts.ink + counts.text + counts.image === 0) return false;
    recordStep(from.page, engine, counts);
    return true;
  }, [recordStep]);

  /** `at`: put the clip's middle on this point of this page (a sticker dragged onto it) instead of the middle of what is on screen. */
  const paste = useCallback((clip: BoardClip | null = peekBoardClip(), at?: { page: string; x: number; y: number }): boolean => {
    const { session, texts, pics, mainVisiblePage, pageSize, readOnly } = o.current;
    if (readOnly) return false;
    if (!clip) { addToast(t("Nothing copied yet. Select an area and copy it first."), "info"); return false; }
    const main = at ? null : mainVisiblePage();
    const pageKey = at?.page ?? main?.key;
    const size = pageKey ? pageSize(pageKey) : null;
    const bounds = pageClipBounds(clip);
    const engine = pageKey ? session.engineOf(pageKey) : null;
    if (!pageKey || !size || !bounds || !engine) return false;
    const view = at ? { x1: at.x, y1: at.y, x2: at.x, y2: at.y } : (() => {
      const band = visiblePageBand(main!.view, main!.page, size.width);
      return { x1: 0, y1: band.top, x2: size.width, y2: band.top + band.height };
    })();
    const { dx, dy } = shiftIntoView(bounds, view, size);

    let inkCount = 0, textCount = 0, imageCount = 0;
    if (clip.ink && !isEmptyInkClip(clip.ink)) {
      const added = engine.pasteClip(clip.ink, dx, dy);
      if (added) inkCount = inkSteps(added);
    }
    const layers = clip.layers ? placeLayers(clip.layers, dx, dy, size) : null;
    if (layers && texts) for (const box of layers.texts) if (texts.addBox(pageKey, box)) textCount += 1;
    if (texts) texts.commit(); // the pasted boxes are one finished edit, not the start of a typing burst
    if (layers && pics) for (const image of layers.images) if (pics.addImage(pageKey, image)) imageCount += 1;
    if (inkCount + textCount + imageCount === 0) return false;
    if (layers?.texts.length && !texts) addToast(t("This note cannot hold text boxes, so they were not pasted."), "info");

    const pasted = pageClipBounds(clip)!;
    const region: InkRegion = {
      page: pageKey, x: Math.max(0, Math.round(pasted.x1 + dx)), y: Math.max(0, Math.round(pasted.y1 + dy)),
      w: Math.max(24, Math.round(pasted.x2 - pasted.x1)), h: Math.max(24, Math.round(pasted.y2 - pasted.y1)),
    };
    setFrame(region);
    recordStep(pageKey, engine, { ink: inkCount, text: textCount, image: imageCount });
    o.current.onPasted();
    return true;
  }, [recordStep]);

  /** One undo / redo for the last paste, while it is still the last thing done (no stack has moved since). */
  const stepPaste = useCallback((direction: "undo" | "redo"): boolean => {
    const from = direction === "undo" ? step : undone, to = direction === "undo" ? undone : step;
    const s = from.current;
    if (!s) return false;
    if (s.at() !== s.atNow) { step.current = null; undone.current = null; return false; }
    from.current = null;
    to.current = s;
    s[direction]();
    s.atNow = s.at();
    return true;
  }, []);
  const undoPaste = useCallback(() => stepPaste("undo"), [stepPaste]);
  const redoPaste = useCallback(() => stepPaste("redo"), [stepPaste]);
  /** The page was touched (an edit may follow on another page's stack): undo goes back to each part's own history. */
  const forget = useCallback(() => { step.current = null; undone.current = null; }, []);
  /** Whether undo / redo would act on the paste: the same check stepPaste makes, so a toolbar button these light is never a
   *  press that does nothing. */
  const stillLast = (s: Step | null) => s !== null && s.at() === s.atNow;
  const canUndoPaste = () => stillLast(step.current);
  const canRedoPaste = () => stillLast(undone.current);

  const active = useContext(PaneCommandsActive);
  const enabled = active && !options.readOnly;
  useEffect(() => {
    if (!enabled) return;
    const panel = () => o.current.panel.current;
    const pageSelection = () => !!window.getSelection()?.toString();
    const stops = [
      onDocument("copy", (e) => { if (frameRef.current && aimedAtBoard(e, panel()) && !pageSelection()) copy(e); }),
      onDocument("paste", (e) => {
        if (!aimedAtBoard(e, panel())) return;
        const held = heldBoardClip(e.clipboardData?.getData("text/plain") ?? "");
        if (!held) return; // text or pictures from elsewhere are not this paste
        e.preventDefault();
        paste(held);
      }),
    ];
    return () => { for (const stop of stops) stop(); };
  }, [enabled, copy, paste]);

  /** 「貼紙」: a clip made for the page it lands on (`build` gets that page's width in units; the sticker panel makes it, so the sticker code stays out of the
   *  boot bundle) placed by the same paste as a copy: in the middle of what is on screen, or at `at` (a point of the window where a drag was let go). The
   *  placed items stay selected. False, with a hint, when nothing was placed. */
  const placeClip = useCallback((build: (pageWidth: number) => BoardClip | null, at?: { x: number; y: number }): boolean => {
    const { mainVisiblePage, pageSize, pageAtPoint } = o.current;
    const dropped = at ? pageAtPoint?.(at.x, at.y) ?? null : null;
    if (at && !dropped) { addToast(t("Let go on a page to place the sticker."), "info"); return false; }
    const key = dropped?.key ?? mainVisiblePage()?.key;
    const size = key ? pageSize(key) : null;
    const clip = size ? build(size.width) : null;
    if (!key || !clip) return false;
    return paste(clip, dropped ? { page: key, x: dropped.x, y: dropped.y } : undefined);
  }, [paste]);

  /** What the frame holds right now, without copying it (「存成貼紙」); null, with the same hint as copy, when it holds nothing. */
  const take = useCallback((): BoardClip | null => clipInFrame(), [clipInFrame]);
  return { frame, setFrame, carry, copy: () => copy(), paste: () => paste(), placeClip, take, undoPaste, redoPaste, forget, canUndoPaste, canRedoPaste };
}
