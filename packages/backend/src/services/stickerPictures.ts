// The pictures inside placed stickers (@onden/markdown placedSticker), for a drawing that cannot load another file: an exported SVG and a published
// page are shown as images, so each picture goes in as a `data:` URL. Only files the reader may see: the address is note content, and anyone who
// can edit a note could write any address in it. A file the server keeps never holds them (composeStickerPictures).
// For a sticker with a white edge it also says which of a picture's pixels are opaque (`cover`), so the edge follows them.

import { MEDIA_TYPES, MEDIA_URL_PREFIX } from "@onden/markdown";
import sharp from "sharp";
import { fillPendingPictures, pendingPicturesIn, readStickerArt, stickerHasEdge, type PictureCover, type PictureHref } from "@onden/markdown/ink";
import { decodePageImages, isPageSticker, type PageImage } from "@onden/markdown/page-images";
import { mediaFiles } from "./mediaFiles.js";

const COVER_PX = 192;

/** A picture's opaque pixels, shrunk; null when it is opaque all over or cannot be read (the edge goes around its rectangle). */
async function coverOf(bytes: Buffer): Promise<PictureCover | null> {
  try {
    // `rotate()`: the way up its camera says, as a browser shows it.
    const { data, info } = await sharp(bytes).rotate().resize(COVER_PX, COVER_PX, { fit: "inside", withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const alpha = new Uint8Array(info.width * info.height);
    let clear = false;
    for (let i = 0; i < alpha.length; i++) { alpha[i] = data[i * info.channels + 3]!; if (alpha[i]! < 255) clear = true; }
    return clear ? { w: info.width, h: info.height, alpha } : null;
  } catch {
    return null;
  }
}

const srcsOf = (stickers: readonly PageImage[]): string[] => stickers.flatMap((sticker) => (readStickerArt(sticker.art)?.images ?? []).map((p) => p.src));

/** The pictures the placed stickers of a stored `page_stickers` value show, on all its pages or those in `pageKeys`. */
export function stickerPictureSrcs(value: string | null | undefined, pageKeys?: readonly string[]): string[] {
  return Object.entries(decodePageImages(value).pages)
    .filter(([key]) => !pageKeys || pageKeys.includes(key))
    .flatMap(([, page]) => srcsOf(page.images.filter(isPageSticker)));
}

/** Picture `filename`, when `mayShow` allows it; null when it refuses, or it is no picture, or not here. */
async function pictureOf(filename: string, mayShow: (filename: string) => Promise<boolean>): Promise<{ url: string; bytes: Buffer } | null> {
  const mime = MEDIA_TYPES[(/\.[^.]+$/.exec(filename)?.[0] ?? "").toLowerCase()]?.mime;
  const bytes = mime && await mayShow(filename) ? await mediaFiles().read(filename) : null;
  return bytes ? { url: `data:${mime};base64,${bytes.toString("base64")}`, bytes } : null;
}

/** For stored `page_stickers` values: each sticker picture's address → its bytes as a `data:` URL, or null (not allowed, not here: a grey box). */
export async function stickerPictureHref(values: ReadonlyArray<string | null | undefined>, mayRead: (filename: string) => Promise<boolean>): Promise<PictureHref> {
  const stickers = values.flatMap((value) => Object.values(decodePageImages(value).pages).flatMap((page) => page.images.filter(isPageSticker)));
  const edged = new Set(srcsOf(stickers.filter(stickerHasEdge)));
  const urls = new Map<string, string | null>();
  const covers = new Map<string, PictureCover | null>();
  for (const src of srcsOf(stickers)) {
    if (urls.has(src)) continue;
    const picture = await pictureOf(src.slice(MEDIA_URL_PREFIX.length), mayRead);
    urls.set(src, picture?.url ?? null);
    if (picture && edged.has(src)) covers.set(src, await coverOf(picture.bytes));
  }
  return Object.assign((src: string) => urls.get(src) ?? null, { cover: (src: string) => covers.get(src) ?? null });
}

/** A kept drawing (@onden/markdown pendingPictureHref) as this reader may see it now: `mayShow` is the rule the picture's own
 *  address answers with (mediaAccess.canReadMedia, or servedSite.siteShowsMedia for the public site), so a sticker shows a
 *  picture exactly while a note's text would. */
export async function composeStickerPictures(svg: string, mayShow: (filename: string) => Promise<boolean>): Promise<string> {
  const urls = new Map<string, string | null>();
  for (const filename of pendingPicturesIn(svg)) urls.set(filename, (await pictureOf(filename, mayShow))?.url ?? null);
  return urls.size === 0 ? svg : fillPendingPictures(svg, (filename) => urls.get(filename) ?? null);
}
