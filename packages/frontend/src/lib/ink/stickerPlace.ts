// Placing a sticker (proposal stickers-2026-12-06 §4, §5.4): a sticker's content as the clip the handwriting page's and the board's paste take. Pure: no screen, no
// saving. Placing IS a paste of a copy (usePageClipboard.paste, useBoardClipboard.placeAtCentre), so a placed sticker is ordinary ink, text boxes and
// pictures with new ids, one undo step, and no link back to the sticker: deleting the sticker for good changes nothing on any page.
//
// Pictures: a sticker names a picture by the hash of its bytes; copying that file into the note is a later batch. Until then a sticker's pictures are
// left out of what is placed (`skippedPictures`), and a sticker that is only pictures cannot be placed.

import { canPlaceSticker, decodeSticker, type StickerContent } from "@onden/markdown/ink";
import type { InkClip } from "./clip";
import { frameScale, mapShape, mapStrokePoint, mapTextBox, type FrameMap } from "./frameTransform";
import type { PageClipLayers } from "./pageClip";

/** A sticker placed by a tap is at most this much of the visible page's width (§5.4). */
export const STICKER_FIT_RATIO = 0.8;

export type PlaceSurface = "page" | "board";
/** Why a sticker cannot be placed here, or "ok". */
export type Placeability = "ok" | "needs-newer-version" | "only-pictures" | "needs-handwriting";

export type StickerPlacement = { ink: InkClip | null; layers: PageClipLayers | null; skippedPictures: number; scale: number };

/** How much a sticker of `box` is scaled when placed on a page `visibleWidth` wide: 1, or whatever brings it down to STICKER_FIT_RATIO of the width. */
export function stickerFitScale(box: { w: number }, visibleWidth: number): number {
  const widest = visibleWidth * STICKER_FIT_RATIO;
  return box.w > widest && box.w > 0 && widest > 0 ? widest / box.w : 1;
}

/** Whether the sticker can be placed on `surface`, in the words the panel greys it out with. A board holds only strokes and shapes (its text boxes
 *  and pictures are hinted at, not placed), so a sticker without handwriting is grey there. */
export function stickerPlaceability(content: StickerContent, surface: PlaceSurface): Placeability {
  if (!canPlaceSticker(content)) return "needs-newer-version";
  const hasInk = content.ink.strokes.length + content.ink.shapes.length > 0;
  if (surface === "board") return hasInk ? "ok" : content.images.length > 0 && content.texts.length === 0 ? "only-pictures" : "needs-handwriting";
  return hasInk || content.texts.length > 0 ? "ok" : "only-pictures";
}

/** The sticker as a clip at its top-left (0, 0), scaled to fit `visibleWidth`. Null when `raw` is not a sticker or holds nothing placeable. */
export function stickerPlacement(raw: unknown, visibleWidth: number): StickerPlacement | null {
  const content = decodeSticker(raw);
  if (!content) return null;
  const k = stickerFitScale(content.box, visibleWidth);
  const map: FrameMap = { from: { x1: 0, y1: 0, x2: content.box.w, y2: content.box.h }, to: { x1: 0, y1: 0, x2: content.box.w * k, y2: content.box.h * k } };
  const grow = frameScale(map);
  const ink: InkClip | null = content.ink.strokes.length + content.ink.shapes.length === 0 ? null : {
    // A line is as much thinner as the drawing is smaller, but never thinner than a hairline.
    strokes: content.ink.strokes.map((s) => ({ ...s, points: s.points.map((p) => mapStrokePoint(p, map)), size: Math.max(0.5, s.size * grow) })),
    shapes: content.ink.shapes.map((s) => ({ ...mapShape(s, map), size: Math.max(0.5, s.size * grow) })),
  };
  const unbounded = { width: Infinity, height: Infinity };
  const texts = content.texts.map((box) => {
    const placed = mapTextBox({ ...box, x: box.x, y: box.y }, map, unbounded);
    return { ...box, ...placed };
  });
  if (!ink && texts.length === 0) return null;
  return { ink, layers: texts.length > 0 ? { texts, images: [] } : null, skippedPictures: content.images.length, scale: k };
}
