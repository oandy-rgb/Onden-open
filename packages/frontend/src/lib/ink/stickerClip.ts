// 「存成貼紙」: what a selection frame holds (the copy's clip: ink, and on a handwriting page its text boxes and pictures) as a sticker's content,
// in page units from the content's own top-left corner (proposal stickers-2026-12-06 §1.3, §5.5). Pure: no screen, no saving.
// Erased parts are already left out by the copy (clip.ts extractInkClip). Pictures keep the page's `src`; the server turns each into the hash of
// its stored bytes (backend services/stickers.ts).

import { placeInkClip, isEmptyInkClip, type InkClip } from "./clip";
import { pageClipBounds, type PageClipLayers } from "./pageClip";

export type StickerClipContent = {
  box: { w: number; h: number };
  ink: InkClip;
  texts: PageClipLayers["texts"];
  images: PageClipLayers["images"];
};

/** The clip moved so its top-left is (0, 0), with its size; null when it holds nothing. Item ids are renumbered (s1, s2…): a sticker's ids only tell its
 *  items apart, and placing it mints new ones. */
export function stickerContentOf(clip: { ink: InkClip | null; layers?: PageClipLayers | null }): StickerClipContent | null {
  const bounds = pageClipBounds(clip);
  if (!bounds) return null;
  const dx = -bounds.x1, dy = -bounds.y1;
  let n = 0;
  const ink = clip.ink && !isEmptyInkClip(clip.ink) ? placeInkClip(clip.ink, dx, dy, () => `s${++n}`) : { strokes: [], shapes: [] };
  return {
    box: { w: Math.round(bounds.x2 - bounds.x1), h: Math.round(bounds.y2 - bounds.y1) },
    ink,
    texts: (clip.layers?.texts ?? []).map((box) => ({ ...box, x: box.x + dx, y: box.y + dy })),
    images: (clip.layers?.images ?? []).map((image) => ({ ...image, x: image.x + dx, y: image.y + dy })),
  };
}
