// 手寫頁的「選取」：選到哪些東西（lib/ink/pageSelection：一組 id，不是拖出來的矩形）、複製／貼上、搬移、縮放、刪除。
// 和白板是同一份剪貼簿（lib/boardClipboard）：複製放進 BoardClip（沒有卡片，帶 `layers`），白板貼上只取筆跡並提示；
// 白板複製的筆跡也貼得進這裡。貼完，選到的就是剛貼上的那些。
//
// 一次編輯（貼上、搬移／縮放、刪除）碰到筆跡、文字框、圖片三份各自的寫入與復原堆疊，所以記一個「一整次」的步驟：
// 復原／重做一次三部分一起退回／重做。之後只要做了別的編輯，這個步驟就作廢，復原回到各堆疊自己的順序：
// 記下三個堆疊的歷史版本（`historyVersion`），復原前任一個不同就不整次退回；按到頁面時也直接作廢（`forget`），
// 因為別頁的筆跡在另一個堆疊。
//
// 外框（`frame`）每次 render 由選到的東西算出來；頁面捲遠了、引擎卸掉時算不出來，沿用上一個。

import { PaneCommandsActive } from "../lib/paneCommands";
import { useContext, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { InkRegion } from "@onden/markdown/ink";
import { addToast } from "../lib/appStore";
import { heldBoardClip, holdBoardClip, peekBoardClip, type BoardClip } from "../lib/boardClipboard";
import { writeClipboard } from "../lib/clipboard";
import { onDocument } from "../lib/globalEvents";
import { t } from "../lib/i18n";
import {
  besideOriginal, copySelection, isEmptyInkClip, liftSelection, pageClipBounds, placeLayers, presentSelection, removeSelection,
  reshapeSelection, selectInRect, selectionBox, shiftIntoView, visibleRect,
  type InkPageSession, type InkRect, type PageSelection, type SelectionGhost, type SelectionSteps, type SelectionStores,
} from "../lib/ink";
import type { PageImagesController } from "../lib/pageImages";
import type { PageTextController } from "../lib/pageText";
import { aimedAtBoard } from "./useBoardClipboard";

/** One edit as one undo step. `at`: the three stacks' history versions it is valid at (read after the edit, or after its last undo / redo). */
type Step = { undo: () => void; redo: () => void; at: () => string; atNow: string };
type Engine = NonNullable<ReturnType<PageClipboardOptions["session"]["engineOf"]>>;

type PageClipboardOptions = {
  session: Pick<InkPageSession<unknown>, "engineOf">;
  texts: PageTextController | null;
  pics: PageImagesController | null;
  /** The page most of the view is over, as the page book reports it (null: none is on screen). */
  mainVisiblePage: () => { key: string; view: Span & { right: number }; page: Span & { width: number } } | null;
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

const rectOf = (r: InkRegion): InkRect => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h });
type Span = { top: number; bottom: number; left: number };

const inkSteps = (selection: { strokeIds: string[]; shapeIds: string[] }) => selection.strokeIds.length + selection.shapeIds.length;

export function usePageClipboard(options: PageClipboardOptions) {
  const o = useRef(options);
  o.current = options;
  const [picked, setPicked] = useState<PageSelection | null>(null);
  const step = useRef<Step | null>(null);
  const undone = useRef<Step | null>(null);
  const lastBox = useRef<{ of: PageSelection; region: InkRegion } | null>(null);

  const stores = useCallback((): SelectionStores => ({ ink: (page) => o.current.session.engineOf(page) ?? null, texts: o.current.texts, images: o.current.pics }), []);

  // What is selected now, and its frame, worked out from the page as it is in this render.
  const selection = picked && presentSelection(stores(), picked);
  if (selection !== picked) setPicked(selection); // what vanished leaves the set for good (adjusted while rendering)
  const size = selection ? options.pageSize(selection.page) : null;
  const box = selection && size ? selectionBox(stores(), selection, size) : null;
  const region: InkRegion | null = selection && box ? { page: selection.page, x: box.x1, y: box.y1, w: box.x2 - box.x1, h: box.y2 - box.y1 } : null;
  if (selection && region) lastBox.current = { of: selection, region };
  const frame = selection ? region ?? (lastBox.current?.of === selection ? lastBox.current.region : null) : null;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const frameRef = useRef(frame);
  frameRef.current = frame;

  /** A rectangle was dragged out (what it touches is selected), or the selection was put away (null). */
  const setFrame = useCallback((next: InkRegion | null) => {
    setPicked(next && selectInRect(stores(), next.page, rectOf(next)));
  }, [stores]);

  /** The selected things as a clip; null (with a hint) when nothing is selected. */
  const take = useCallback((): BoardClip | null => {
    const now = selectionRef.current;
    const copy = now && copySelection(stores(), now);
    if (!copy || (!copy.ink && !copy.layers)) { addToast(t("Nothing in the frame to copy."), "info"); return null; }
    return { cards: [], links: [], ...copy };
  }, [stores]);

  /** Copy button / Ctrl+C. `event` present: write into the page's own copy event (no permission prompt). */
  const copy = useCallback((event?: ClipboardEvent): boolean => {
    const clip = take();
    if (!clip) return false;
    const text = holdBoardClip(clip);
    if (event?.clipboardData) { event.clipboardData.setData("text/plain", text); event.preventDefault(); }
    else void writeClipboard(text).catch(() => { /* the app's own clipboard still holds it for the paste button */ });
    addToast(t("Copied. Paste it on any handwriting page or board."), "info");
    return true;
  }, [take]);

  /** Make an edit that changed `counts` history steps on each stack the one undo / redo step it was. */
  const recordStep = useCallback((pageKey: string, engine: Engine, counts: SelectionSteps) => {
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

  /** The frame was moved or pulled from `from` to `to`: the selected things go along, as one undo step. */
  const carry = useCallback((from: InkRegion, to: InkRegion): boolean => {
    const { session, pageSize, readOnly } = o.current;
    const now = selectionRef.current;
    const size = pageSize(from.page), engine = session.engineOf(from.page);
    if (readOnly || !now || now.page !== from.page || !size || !engine) return false;
    const counts = reshapeSelection(stores(), now, { from: rectOf(from), to: rectOf(to) }, size);
    if (counts.ink + counts.text + counts.image === 0) return false;
    recordStep(from.page, engine, counts);
    setPicked({ ...now }); // measured again
    return true;
  }, [recordStep, stores]);

  const remove = useCallback((): boolean => {
    const { session, readOnly } = o.current;
    const now = selectionRef.current;
    const engine = now && session.engineOf(now.page);
    if (readOnly || !now || !engine) return false;
    recordStep(now.page, engine, removeSelection(stores(), now));
    setPicked(null);
    return true;
  }, [recordStep, stores]);

  /** The selected things, following a drag before anything changes (the frame layer calls this as the drag starts). */
  const lift = useCallback((sheet: HTMLElement): SelectionGhost | null => {
    const now = selectionRef.current, box = frameRef.current;
    const size = now && o.current.pageSize(now.page);
    if (!now || !box || !size) return null;
    return liftSelection({ sheet, selection: now, box: rectOf(box), pageWidth: size.width, engine: o.current.session.engineOf(now.page) ?? null });
  }, []);

  /** `at`: put the clip's middle on this point of this page (a sticker dragged onto it) instead of the middle of what is on screen. */
  const paste = useCallback((clip: BoardClip | null = peekBoardClip(), at?: { page: string; x: number; y: number }, isCopy = true): boolean => {
    const { session, texts, pics, mainVisiblePage, pageSize, readOnly } = o.current;
    if (readOnly) return false;
    if (!clip) { addToast(t("Nothing copied yet. Select an area and copy it first."), "info"); return false; }
    const main = at ? null : mainVisiblePage();
    const pageKey = at?.page ?? main?.key;
    const size = pageKey ? pageSize(pageKey) : null;
    const bounds = pageClipBounds(clip);
    const engine = pageKey ? session.engineOf(pageKey) : null;
    if (!pageKey || !size || !bounds || !engine) return false;
    const view = at ? { x1: at.x, y1: at.y, x2: at.x, y2: at.y } : visibleRect(main!.view, main!.page, size.width);
    let { dx, dy } = shiftIntoView(bounds, view, size);
    // The original is still where this copy was taken from: put the copy beside it, not on it.
    if (isCopy && !at && selectInRect(stores(), pageKey, bounds)) ({ dx, dy } = besideOriginal(bounds, { dx, dy }, view, size));

    const added: PageSelection = { page: pageKey, strokeIds: [], shapeIds: [], textIds: [], imageIds: [] };
    const counts: SelectionSteps = { ink: 0, text: 0, image: 0 };
    if (clip.ink && !isEmptyInkClip(clip.ink)) {
      const ink = engine.pasteClip(clip.ink, dx, dy);
      if (ink) { added.strokeIds = ink.strokeIds; added.shapeIds = ink.shapeIds; counts.ink = inkSteps(ink); }
    }
    const layers = clip.layers ? placeLayers(clip.layers, dx, dy, size) : null;
    if (layers && texts) for (const box of layers.texts) { const made = texts.addBox(pageKey, box); if (made) added.textIds.push(made.id); }
    if (texts) texts.commit(); // the pasted boxes are one finished edit, not the start of a typing burst
    if (layers && pics) for (const image of layers.images) { const made = pics.addImage(pageKey, image); if (made) added.imageIds.push(made.id); }
    pics?.clearSelection(); // the pasted pictures are in this selection, not the picture tool's
    counts.text = added.textIds.length;
    counts.image = added.imageIds.length;
    if (counts.ink + counts.text + counts.image === 0) return false;
    if (layers?.texts.length && !texts) addToast(t("This note cannot hold text boxes, so they were not pasted."), "info");

    setPicked(added);
    recordStep(pageKey, engine, counts);
    o.current.onPasted();
    return true;
  }, [recordStep, stores]);

  /** One undo / redo for the last edit, while it is still the last thing done (no stack has moved since). */
  const stepEdit = useCallback((direction: "undo" | "redo"): boolean => {
    const from = direction === "undo" ? step : undone, to = direction === "undo" ? undone : step;
    const s = from.current;
    if (!s) return false;
    if (s.at() !== s.atNow) { step.current = null; undone.current = null; return false; }
    from.current = null;
    to.current = s;
    s[direction]();
    s.atNow = s.at();
    setPicked((now) => now && { ...now }); // measured again
    return true;
  }, []);
  const undoPaste = useCallback(() => stepEdit("undo"), [stepEdit]);
  const redoPaste = useCallback(() => stepEdit("redo"), [stepEdit]);
  /** The page was touched (an edit may follow on another page's stack): undo goes back to each part's own history. */
  const forget = useCallback(() => { step.current = null; undone.current = null; }, []);
  /** Whether undo / redo would act on the edit: the same check stepEdit makes, so a toolbar button these light is never a
   *  press that does nothing. */
  const stillLast = (s: Step | null) => s !== null && s.at() === s.atNow;
  const canUndoPaste = () => stillLast(step.current);
  const canRedoPaste = () => stillLast(undone.current);

  const active = useContext(PaneCommandsActive);
  const enabled = active && !options.readOnly;
  const hasSelection = () => selectionRef.current !== null;
  useEffect(() => {
    if (!enabled) return;
    const panel = () => o.current.panel.current;
    const pageSelection = () => !!window.getSelection()?.toString();
    const stops = [
      onDocument("copy", (e) => { if (hasSelection() && aimedAtBoard(e, panel()) && !pageSelection()) copy(e); }),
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
    return paste(clip, dropped ? { page: key, x: dropped.x, y: dropped.y } : undefined, false);
  }, [paste]);

  return { frame, setFrame, carry, lift, remove, copy: () => copy(), paste: () => paste(), placeClip, take, undoPaste, redoPaste, forget, canUndoPaste, canRedoPaste };
}
