// 「存成貼紙」: what a selection frame holds (the copy's clip: ink, and on a handwriting page its text boxes and pictures) as a sticker's content,
// in page units from the content's own top-left corner (proposal stickers-2026-12-06 §1.3, §5.5). Pure: no screen, no saving.
// Erased parts are already left out by the copy (clip.ts extractInkClip). Pictures keep the page's `src`; the server turns each into the hash of
// its stored bytes (backend services/stickers.ts). A sticker placed on the page goes back in as its strokes, words and pictures.

import { readStickerArt, splitSticker } from "@onden/markdown/ink";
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
export function stickerContentOf(held: { ink: InkClip | null; layers?: PageClipLayers | null }): StickerClipContent | null {
  const clip = withStickersSplit(held);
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

/** The clip with each placed sticker in it turned into what it holds (a sticker this version cannot read is left out): what a sticker is saved from,
 *  and what a board, which has no picture layer, is handed (hooks/useBoardClipboard). */
export function withStickersSplit<Clip extends { ink: InkClip | null; layers?: PageClipLayers | null }>(clip: Clip): Clip {
  if (!clip.layers?.images.some((image) => image.art)) return clip;
  const ink: InkClip = { strokes: [...(clip.ink?.strokes ?? [])], shapes: [...(clip.ink?.shapes ?? [])] };
  const layers: PageClipLayers = { texts: [...clip.layers.texts], images: [] };
  let n = 0;
  for (const image of clip.layers.images) {
    if (!image.art) { layers.images.push(image); continue; }
    const art = readStickerArt(image.art);
    if (!art) continue;
    const flat = splitSticker(image, art, () => `p${++n}`);
    ink.strokes.push(...flat.ink.strokes);
    ink.shapes.push(...flat.ink.shapes);
    layers.texts.push(...flat.texts);
    layers.images.push(...flat.pictures);
  }
  // No ink of its own and none out of the stickers stays "no ink", not an empty drawing.
  return { ...clip, ink: ink.strokes.length + ink.shapes.length > 0 ? ink : clip.ink, layers };
}
