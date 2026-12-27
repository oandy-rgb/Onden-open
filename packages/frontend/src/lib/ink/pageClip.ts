// 手寫頁（與 PDF 頁的手寫層）的複製貼上：一個框裡的筆跡＋文字框＋圖片，取成一份獨立的副本。
// 筆跡部分就是白板用的 InkClip（clip.ts），所以白板與手寫頁互貼走同一份剪貼簿（lib/boardClipboard）：
// 白板沒有文字框與圖片層，白板貼上時只貼筆跡並明說；這裡的純函式沒有畫面也不碰存檔。
// 貼上的文字框與圖片 id 由各自的控制器（PageTextController／PageImagesController）換新；筆跡由 placeInkClip 換新。

import { turnedBounds, type PageImage } from "@onden/markdown/page-images";
import type { PageTextBox } from "@onden/markdown/page-text";
import { inkClipBounds, isEmptyInkClip, type InkClip } from "./clip";
import type { InkRect } from "./select";

/** A text box without its id and edit time: the stored id is not copied, the paste mints its own. */
export type ClipTextBox = Pick<PageTextBox, "x" | "y" | "w" | "text" | "size" | "color" | "align">;
export type ClipImage = Pick<PageImage, "x" | "y" | "w" | "h" | "src" | "alt"> & Partial<Pick<PageImage, "art" | "rot" | "fx">>;
/** What a handwriting page has besides ink. */
export type PageClipLayers = { texts: ClipTextBox[]; images: ClipImage[] };

/** A line of a text box is about this many times its font size tall (a box stores no height). */
const TEXT_LINE_HEIGHT = 1.4;

export const isEmptyLayers = (layers: PageClipLayers | null | undefined): boolean => !layers || (layers.texts.length === 0 && layers.images.length === 0);

/** A text box's rectangle in page units; its height is estimated from the number of lines it has
 *  (soft wrapping is not known here, so a long paragraph is taller on the page than this). */
export function textBoxRect(box: Pick<PageTextBox, "x" | "y" | "w" | "text" | "size">): InkRect {
  const lines = Math.max(1, box.text.split("\n").length);
  return { x1: box.x, y1: box.y, x2: box.x + box.w, y2: box.y + box.size * TEXT_LINE_HEIGHT * lines };
}

export const imageRect = (image: Pick<PageImage, "x" | "y" | "w" | "h" | "rot">): InkRect => {
  const { minX, minY, maxX, maxY } = turnedBounds(image);
  return { x1: minX, y1: minY, x2: maxX, y2: maxY };
};

const overlaps = (a: InkRect, b: InkRect): boolean => a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2;

export type PageContents = { texts: readonly PageTextBox[]; images: readonly PageImage[] };

/** The text boxes and pictures a frame touches (the ink is the engine's `itemsInRect`). */
export function layersInRect(contents: PageContents, rect: InkRect): { textIds: string[]; imageIds: string[] } {
  return {
    textIds: contents.texts.filter((box) => box.text.trim() !== "" && overlaps(textBoxRect(box), rect)).map((box) => box.id),
    imageIds: contents.images.filter((image) => overlaps(imageRect(image), rect)).map((image) => image.id),
  };
}

/** Independent copies of the chosen text boxes and pictures. */
export function extractLayers(contents: PageContents, picked: { textIds: readonly string[]; imageIds: readonly string[] }): PageClipLayers {
  const textIds = new Set(picked.textIds), imageIds = new Set(picked.imageIds);
  return {
    texts: contents.texts.filter((box) => textIds.has(box.id)).map(({ x, y, w, text, size, color, align }) => ({ x, y, w, text, size, color, align })),
    // A copy of everything but its id and edit time: a placed sticker's content, and a turn.
    images: contents.images.filter((image) => imageIds.has(image.id)).map(({ id: _id, updated_at: _at, ...image }) => image),
  };
}

/** Box around the whole clip (page units), or null when it is empty. */
export function pageClipBounds(clip: { ink: InkClip | null; layers?: PageClipLayers | null }): InkRect | null {
  const boxes: InkRect[] = [];
  const ink = clip.ink && !isEmptyInkClip(clip.ink) ? inkClipBounds(clip.ink) : null;
  if (ink) boxes.push(ink);
  for (const box of clip.layers?.texts ?? []) boxes.push(textBoxRect(box));
  for (const image of clip.layers?.images ?? []) boxes.push(imageRect(image));
  if (boxes.length === 0) return null;
  return boxes.reduce((a, b) => ({ x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) }));
}

/** How far to move a clip with `bounds` so it sits in the middle of `view`, kept inside the page
 *  (a clip larger than the page keeps its top-left corner on the page). */
export function shiftIntoView(bounds: InkRect, view: InkRect, page: { width: number; height: number }): { dx: number; dy: number } {
  const w = bounds.x2 - bounds.x1, h = bounds.y2 - bounds.y1;
  const left = Math.max(0, Math.min(page.width - w, (view.x1 + view.x2) / 2 - w / 2));
  const top = Math.max(0, Math.min(page.height - h, (view.y1 + view.y2) / 2 - h / 2));
  return { dx: Math.round(left - bounds.x1), dy: Math.round(top - bounds.y1) };
}

/** The part of a page on screen, in page units: what a zoomed, scrolled view really shows (both directions).
 *  `view` and `page` are client rects of the scrolling element and of the page. */
export function visibleRect(
  view: { top: number; bottom: number; left: number; right: number },
  page: { top: number; bottom: number; left: number; width: number },
  pageWidth: number,
): InkRect {
  const unit = pageWidth / (page.width > 0 ? page.width : pageWidth);
  const x1 = Math.max(0, (view.left - page.left) * unit), y1 = Math.max(0, (view.top - page.top) * unit);
  return {
    x1, y1,
    x2: Math.max(x1, Math.min(pageWidth, (view.right - page.left) * unit)),
    y2: Math.max(y1, (Math.min(view.bottom, page.bottom) - page.top) * unit),
  };
}

/** Space between an original and the copy put beside it (page units). */
const BESIDE_GAP = 40;

/** `shift` if the copy it gives clears the original (`bounds`); else the move that puts the copy under, right of,
 *  left of or over it: the first of these that is wholly visible, else the first wholly on the page. */
export function besideOriginal(
  bounds: InkRect, shift: { dx: number; dy: number }, view: InkRect, page: { width: number; height: number },
): { dx: number; dy: number } {
  const at = (s: { dx: number; dy: number }): InkRect => ({ x1: bounds.x1 + s.dx, y1: bounds.y1 + s.dy, x2: bounds.x2 + s.dx, y2: bounds.y2 + s.dy });
  if (!overlaps(at(shift), bounds)) return shift;
  const w = bounds.x2 - bounds.x1, h = bounds.y2 - bounds.y1;
  const choices = [
    { dx: shift.dx, dy: Math.ceil(h + BESIDE_GAP) }, { dx: Math.ceil(w + BESIDE_GAP), dy: shift.dy },
    { dx: -Math.ceil(w + BESIDE_GAP), dy: shift.dy }, { dx: shift.dx, dy: -Math.ceil(h + BESIDE_GAP) },
  ];
  const within = (r: InkRect, box: InkRect) => r.x1 >= box.x1 && r.y1 >= box.y1 && r.x2 <= box.x2 && r.y2 <= box.y2;
  const sheet = { x1: 0, y1: 0, x2: page.width, y2: page.height };
  return choices.find((c) => !overlaps(at(c), bounds) && within(at(c), view) && within(at(c), sheet))
    ?? choices.find((c) => !overlaps(at(c), bounds) && within(at(c), sheet))
    ?? { dx: shift.dx + BESIDE_GAP, dy: shift.dy + BESIDE_GAP }; // no room clear of it (it fills the page): at least visibly off it
}

/** The layers moved by (dx, dy), kept inside the page. */
export function placeLayers(layers: PageClipLayers, dx: number, dy: number, page: { width: number; height: number }): PageClipLayers {
  const clamp = (n: number, max: number) => Math.min(Math.max(0, max), Math.max(0, n));
  return {
    texts: layers.texts.map((box) => ({ ...box, x: clamp(box.x + dx, page.width - box.w), y: Math.max(0, box.y + dy) })),
    // What is seen stays on the page: a turned picture's box can start outside its x / y.
    images: layers.images.map((image) => {
      const x = image.x + dx, y = image.y + dy, box = turnedBounds({ ...image, x, y });
      return { ...image, x: x + clamp(box.minX, page.width - (box.maxX - box.minX)) - box.minX, y: y + clamp(box.minY, page.height - (box.maxY - box.minY)) - box.minY };
    }),
  };
}
