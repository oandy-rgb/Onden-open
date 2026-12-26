// The pictures inside placed stickers (@onden/markdown placedSticker), for a drawing that cannot load another file: an exported SVG and a published
// page are shown as images, so each picture goes in as a `data:` URL. Only files the reader may see: the address is note content, and anyone who
// can edit a note could write any address in it. A file the server keeps never holds them (composeStickerPictures).

import { MEDIA_TYPES, MEDIA_URL_PREFIX } from "@onden/markdown";
import { fillPendingPictures, pendingPicturesIn, readStickerArt, type PictureHref } from "@onden/markdown/ink";
import { decodePageImages, isPageSticker } from "@onden/markdown/page-images";
import { mediaFiles } from "./mediaFiles.js";

/** The pictures the placed stickers of a stored `page_stickers` value show, on all its pages or those in `pageKeys`. */
export function stickerPictureSrcs(value: string | null | undefined, pageKeys?: readonly string[]): string[] {
  return Object.entries(decodePageImages(value).pages)
    .filter(([key]) => !pageKeys || pageKeys.includes(key))
    .flatMap(([, page]) => page.images.filter(isPageSticker).flatMap((sticker) => (readStickerArt(sticker.art)?.images ?? []).map((p) => p.src)));
}

/** The bytes of picture `filename` as a `data:` URL; null when `mayShow` refuses it, or it is no picture, or not here. */
async function dataUrlOf(filename: string, mayShow: (filename: string) => Promise<boolean>): Promise<string | null> {
  const mime = MEDIA_TYPES[(/\.[^.]+$/.exec(filename)?.[0] ?? "").toLowerCase()]?.mime;
  const bytes = mime && await mayShow(filename) ? await mediaFiles().read(filename) : null;
  return bytes ? `data:${mime};base64,${bytes.toString("base64")}` : null;
}

/** For stored `page_stickers` values: each sticker picture's address → its bytes as a `data:` URL, or null (not allowed, not here: a grey box). */
export async function stickerPictureHref(values: ReadonlyArray<string | null | undefined>, mayRead: (filename: string) => Promise<boolean>): Promise<PictureHref> {
  const urls = new Map<string, string | null>();
  for (const src of values.flatMap((value) => stickerPictureSrcs(value))) {
    if (!urls.has(src)) urls.set(src, await dataUrlOf(src.slice(MEDIA_URL_PREFIX.length), mayRead));
  }
  return (src) => urls.get(src) ?? null;
}

/** A kept drawing (@onden/markdown pendingPictureHref) as this reader may see it now: `mayShow` is the rule the picture's own
 *  address answers with (mediaAccess.canReadMedia, or servedSite.siteShowsMedia for the public site), so a sticker shows a
 *  picture exactly while a note's text would. */
export async function composeStickerPictures(svg: string, mayShow: (filename: string) => Promise<boolean>): Promise<string> {
  const urls = new Map<string, string | null>();
  for (const filename of pendingPicturesIn(svg)) urls.set(filename, await dataUrlOf(filename, mayShow));
  return urls.size === 0 ? svg : fillPendingPictures(svg, (filename) => urls.get(filename) ?? null);
}
