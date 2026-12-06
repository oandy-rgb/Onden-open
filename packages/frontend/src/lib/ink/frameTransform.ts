// 選取框帶著裡面的東西搬移與縮放：純函式，沒有畫面也不碰存檔。
// 一次搬移或縮放就是「舊框 → 新框」的一個對應（FrameMap）；筆畫、形狀、文字框、圖片都用同一個對應，
// 所以各部分算出來的位置一致。縮放一律等比例（x、y 同一個倍率），錨點是被拖角的對角。
// 文字框沒有高度（高度由字級與行數決定），縮放時字級取最接近的既有三種之一。

import { PAGE_IMAGE_MIN_SIDE, type PageImage } from "@onden/markdown/page-images";
import { PAGE_TEXT_MIN_WIDTH, PAGE_TEXT_SIZES, type PageTextBox } from "@onden/markdown/page-text";
import type { InkRect } from "./select";
import type { InkShape, InkStroke } from "./types";

export type FrameCorner = "nw" | "ne" | "sw" | "se";
/** Everything inside `from` goes to the same place inside `to`; `to` is `from` moved and scaled uniformly. */
export type FrameMap = { from: InkRect; to: InkRect };
type PageBounds = { width: number; height: number };

/** The smallest side a frame may be scaled down to (page units): below it the content is a speck nobody can grab. */
export const FRAME_MIN_SIDE = 24;

const width = (r: InkRect) => r.x2 - r.x1;
const height = (r: InkRect) => r.y2 - r.y1;

/** How many times larger the content gets (1: it only moved). */
export const frameScale = (m: FrameMap): number => (width(m.from) > 0 ? width(m.to) / width(m.from) : 1);

const mapX = (x: number, m: FrameMap): number => m.to.x1 + (x - m.from.x1) * frameScale(m);
const mapY = (y: number, m: FrameMap): number => m.to.y1 + (y - m.from.y1) * frameScale(m);

/** `rect` moved by (dx, dy), kept inside `page`. */
export function moveFrame(rect: InkRect, dx: number, dy: number, page: PageBounds): InkRect {
  const w = width(rect), h = height(rect);
  const x1 = Math.min(Math.max(0, rect.x1 + dx), Math.max(0, page.width - w));
  const y1 = Math.min(Math.max(0, rect.y1 + dy), Math.max(0, page.height - h));
  return { x1, y1, x2: x1 + w, y2: y1 + h };
}

/** `rect` with `corner` pulled to `pointer`, the opposite corner staying put and the proportions kept:
 *  the scale follows whichever of the two directions the pointer moved further, never below
 *  FRAME_MIN_SIDE on the short side and never past `page`. */
export function scaleFrameFromCorner(rect: InkRect, corner: FrameCorner, pointer: { x: number; y: number }, page: PageBounds): InkRect {
  const w = width(rect), h = height(rect);
  if (w <= 0 || h <= 0) return rect;
  const west = corner === "nw" || corner === "sw", north = corner === "nw" || corner === "ne";
  const ax = west ? rect.x2 : rect.x1, ay = north ? rect.y2 : rect.y1;
  const toward = (sign: boolean, d: number) => Math.max(0, sign ? -d : d);
  const wanted = Math.max(toward(west, pointer.x - ax) / w, toward(north, pointer.y - ay) / h);
  const room = Math.min((west ? ax : page.width - ax) / w, (north ? ay : page.height - ay) / h);
  const smallest = FRAME_MIN_SIDE / Math.min(w, h);
  const k = Math.max(Math.min(smallest, room), Math.min(wanted, room));
  const x1 = west ? ax - w * k : ax, y1 = north ? ay - h * k : ay;
  return { x1, y1, x2: x1 + w * k, y2: y1 + h * k };
}

/** The text size (one of the three the page offers) closest to `size`. */
export function nearestTextSize(size: number): number {
  return Object.values(PAGE_TEXT_SIZES).reduce((best, s) => (Math.abs(s - size) < Math.abs(best - size) ? s : best));
}

type Placed = Pick<PageTextBox, "x" | "y" | "w" | "size">;

/** A text box after the map: position and width scale, the size follows to the closest offered one
 *  (a box that only moves keeps its size, even an unusual stored one). */
export function mapTextBox(box: Placed, m: FrameMap, page: PageBounds): Placed {
  const k = frameScale(m);
  const w = Math.max(PAGE_TEXT_MIN_WIDTH, box.w * k);
  return {
    x: Math.min(Math.max(0, mapX(box.x, m)), Math.max(0, page.width - w)),
    y: Math.max(0, mapY(box.y, m)),
    w,
    size: Math.abs(k - 1) < 1e-9 ? box.size : nearestTextSize(box.size * k),
  };
}

/** A picture after the map, kept on the page. */
export function mapImage(image: Pick<PageImage, "x" | "y" | "w" | "h">, m: FrameMap, page: PageBounds): Pick<PageImage, "x" | "y" | "w" | "h"> {
  const k = frameScale(m);
  const w = Math.max(PAGE_IMAGE_MIN_SIDE, image.w * k), h = Math.max(PAGE_IMAGE_MIN_SIDE, image.h * k);
  return {
    x: Math.min(Math.max(0, mapX(image.x, m)), Math.max(0, page.width - w)),
    y: Math.min(Math.max(0, mapY(image.y, m)), Math.max(0, page.height - h)),
    w, h,
  };
}

/** A point of a stroke or shape after the map (pressure and other trailing values are kept). */
export const mapStrokePoint = (p: InkStroke["points"][number], m: FrameMap): InkStroke["points"][number] =>
  [mapX(p[0], m), mapY(p[1], m), ...p.slice(2)] as InkStroke["points"][number];

export const mapShape = (shape: InkShape, m: FrameMap): InkShape => ({
  ...shape,
  start: [mapX(shape.start[0], m), mapY(shape.start[1], m)],
  end: [mapX(shape.end[0], m), mapY(shape.end[1], m)],
});
