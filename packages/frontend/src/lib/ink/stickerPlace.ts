// A library sticker as the clip a board's paste takes (and a handwriting tab without a picture layer): its strokes, shapes and words scaled to the
// page, with new ids when pasted. Pure: no screen, no saving. On a handwriting page with a picture layer a sticker is placed as ONE object instead
// (@onden/markdown placedSticker.ts, hooks/useStickerPlacing).

import { canPlaceSticker, decodeSticker, stickerArtOf, type StickerArt, type StickerContent } from "@onden/markdown/ink";
import type { Sticker } from "@onden/contract";
import { isPageImageSrc } from "@onden/markdown/page-images";
import type { InkClip } from "./clip";
import { frameScale, mapShape, mapStrokePoint, mapTextBox, type FrameMap } from "./frameTransform";
import type { PageClipLayers } from "./pageClip";

/** A sticker placed by a tap is at most this much of the visible page's width (§5.4). */
export const STICKER_FIT_RATIO = 0.8;

/** "ink-only": a handwriting page with no layer for pictures or text boxes (the 「手寫」 tab of a note whose content is itself a page). */
export type PlaceSurface = "page" | "board" | "ink-only";
/** Why a sticker cannot be placed here, or "ok". */
export type Placeability = "ok" | "needs-newer-version" | "only-pictures" | "needs-handwriting" | "needs-ink" | "picture-not-here";

/** What a page places as one object: the name and, when this version can draw it here, what it is made of (`missing`: pictures not on this device). */
export type PlaceableSticker = { id: string; name: string; made: () => { art: StickerArt; missing: number } | null };

/** One of the person's own stickers as that. */
export const placeableSticker = (sticker: Sticker): PlaceableSticker => ({
  id: sticker.id, name: sticker.name,
  made: () => { const content = decodeSticker(sticker.content); return content && stickerArtOf(content, stickerPictureSrc); },
});

export type StickerPlacement = { ink: InkClip | null; layers: PageClipLayers | null; skippedPictures: number; scale: number };

/** How much a sticker of `box` is scaled when placed on a page `visibleWidth` wide: 1, or whatever brings it down to STICKER_FIT_RATIO of the width. */
export function stickerFitScale(box: { w: number }, visibleWidth: number): number {
  const widest = visibleWidth * STICKER_FIT_RATIO;
  return box.w > widest && box.w > 0 && widest > 0 ? widest / box.w : 1;
}

/** Whether the sticker can be placed on `surface`, in the words the panel greys it out with. A board holds only strokes and shapes (its text boxes
 *  and pictures are hinted at, not placed), so a sticker without handwriting is grey there. A page takes everything; a sticker that is only
 *  pictures needs one of them to be on this device (`src` on the picture, as the server lists it). An ink-only page takes strokes and shapes. */
export function stickerPlaceability(content: StickerContent, surface: PlaceSurface): Placeability {
  if (!canPlaceSticker(content)) return "needs-newer-version";
  const hasInk = content.ink.strokes.length + content.ink.shapes.length > 0;
  if (surface === "ink-only") return hasInk ? "ok" : "needs-ink";
  if (surface === "board") return hasInk ? "ok" : content.images.length > 0 && content.texts.length === 0 ? "only-pictures" : "needs-handwriting";
  return hasInk || content.texts.length > 0 || content.images.some((image) => stickerPictureSrc(image) !== null) ? "ok" : "picture-not-here";
}

/** Where this device has a listed sticker's picture, or null. */
export function stickerPictureSrc(image: object): string | null {
  const src = (image as { src?: unknown }).src;
  return isPageImageSrc(src) ? src : null;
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
