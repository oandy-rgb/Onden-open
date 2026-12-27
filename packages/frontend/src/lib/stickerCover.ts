// Which pixels of a sticker's picture are opaque, for its white edge (@onden/markdown placedSticker, `cover`): only a browser can decode a picture,
// so this is the app's half of it (the server's is services/stickerPictures). Kept per address for as long as the page is open; a picture that is
// opaque all over, cannot be read or is not decoded yet has none, and the edge goes around its rectangle.

import { useEffect, useState } from "react";
import { MEDIA_URL_PREFIX } from "@onden/markdown";
import type { PictureCover, PictureCoverOf, StickerArt } from "@onden/markdown/ink";
import { decodePageImages, isPageSticker } from "@onden/markdown/page-images";
import { readStickerArt, stickerEdgePictures, stickerHasEdge } from "@onden/markdown/ink";
import { downloadMedia } from "./data";
import { registerModuleState } from "./moduleState";

const COVER_PX = 192;
const known = new Map<string, PictureCover | null>();
const loading = new Map<string, Promise<void>>();

export const stickerCoverOf: PictureCoverOf = (src) => known.get(src) ?? null;

async function decode(src: string): Promise<PictureCover | null> {
  const url = src.startsWith(MEDIA_URL_PREFIX) ? URL.createObjectURL(await downloadMedia(src)) : src;
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // Up as well as down: a drawing (SVG) that calls itself 32 wide is still sharp at this size.
    const k = COVER_PX / Math.max(image.naturalWidth, image.naturalHeight);
    const w = Math.max(1, Math.round(image.naturalWidth * k)), h = Math.max(1, Math.round(image.naturalHeight * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    let clear = false;
    for (let i = 0; i < alpha.length; i++) { alpha[i] = pixels[i * 4 + 3]!; if (alpha[i]! < 255) clear = true; }
    return clear ? { w, h, alpha } : null;
  } finally {
    if (url !== src) URL.revokeObjectURL(url);
  }
}

/** Decode these pictures (by stored address); resolves when each is known or could not be read (tried again next time). */
function loadStickerCovers(srcs: readonly string[]): Promise<unknown> {
  return Promise.all(srcs.filter((src) => !known.has(src)).map((src) => {
    let running = loading.get(src);
    if (!running) {
      running = decode(src).then((cover) => { known.set(src, cover); }, () => {}).finally(() => loading.delete(src));
      loading.set(src, running);
    }
    return running;
  }));
}

/** The pictures of every edged sticker in a stored `page_stickers` value (or the joined one), decoded (before an SVG of the page is built). */
export function loadEdgeCovers(stored: string | null | undefined): Promise<unknown> {
  const srcs = Object.values(decodePageImages(stored).pages)
    .flatMap((page) => page.images.filter((image) => isPageSticker(image) && stickerHasEdge(image)))
    .flatMap((image) => { const art = readStickerArt(image.art); return art ? stickerEdgePictures(art) : []; });
  return loadStickerCovers(srcs);
}

/** `stickerCoverOf` for one sticker on screen: a new function once its pictures are decoded, so what is drawn from it is drawn again. */
export function useStickerCovers(art: StickerArt | null, wanted: boolean): PictureCoverOf {
  const [cover, setCover] = useState<{ of: PictureCoverOf }>({ of: stickerCoverOf });
  useEffect(() => {
    const pictures = wanted && art ? stickerEdgePictures(art) : [];
    if (pictures.length === 0) return;
    let live = true;
    void loadStickerCovers(pictures).then(() => { if (live) setCover({ of: (src) => stickerCoverOf(src) }); });
    return () => { live = false; };
  }, [art, wanted]);
  return cover.of;
}

registerModuleState({ name: "stickerCover", scope: "workspace", clear: () => { known.clear(); loading.clear(); } });
