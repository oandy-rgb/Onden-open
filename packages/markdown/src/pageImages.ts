// Pictures on a page (`page_images`) — the stored format and its three-way
// merge, one module for the app (lib/pageImages, which edits and saves it) and
// the server (which merges a save into what another device stored meanwhile,
// services/attributeWrites). Pure: no DOM, no pipeline imports. The sibling of
// the text boxes (pageText.ts), laid out the same way:
//
//   { v: 1, pages: { [pageKey]: { images: [{ id, x, y, w, h, src, alt, updated_at }] } } }
//
// It is its own attribute, not part of `ink_data` (pen strokes are drawn over
// the pictures, and the stroke format changes on its own) and not part of
// `page_text` (a picture and a caption are different edits and never merge
// against each other).
//
// pageKey is the one of pageText.ts (`page` for a handwriting note, `pdf:<n>`
// and `slide:<id>` reserved). Coordinates and sizes are PAGE UNITS, independent
// of zoom: x/y the picture's top-left, w/h its size (the picture keeps the
// aspect ratio it was inserted with). Pictures are drawn in list order, later
// ones over earlier ones, all under the pen strokes; placed stickers are always
// over the pictures (stickersOnTop).
//
// `src` is the picture's media address, `/api/media/<id>` (media grammar:
// mediaRefs.ts), so the server's ownership claim and read check find it in the
// attribute like any other reference. Anything else is not a picture and is
// dropped when read. `alt` is the picture's description (the file's name).
// `rot` (optional) turns it, in degrees clockwise about its middle; `fx`
// (optional) is reserved for an effect such as a white outline and is kept.
//
// A PLACED STICKER is an entry with its own content, `art` (placedSticker.ts),
// and no address (`src` is "" once read). In memory it sits in the page's list
// like a picture, so selecting, moving, undo and merge are one code. STORED it
// is apart, in the note's `page_stickers` attribute, the same shape:
//
//   page_images    { v: 1, pages: { [pageKey]: { images: [pictures] } } }
//   page_stickers  { v: 1, pages: { [pageKey]: { images: [stickers] } } }
//
// because a version that knows no stickers drops an entry without a media
// address when it saves or merges `page_images`, and leaves an attribute it does
// not know as it is. joinPagePictures / splitPagePictures are the way between
// the two stored values and the one list.
//
// Merge, by picture id and per page: pictures added on either side are kept;
// changed on one side only: that side's version; changed on both differently:
// the incoming (later) save wins and the stored version is reported as a
// conflict, so a person can get it back; removed on one side, changed on the
// other: the change is kept (reported). Unknown fields travel unchanged, and a
// value with `v` above PAGE_IMAGES_VERSION is opened read-only
// (isPageImagesReadOnly).

import { cutToGraphemes } from "./graphemes.js";
import { isJsonRecord as isRecord, decodePagedItems, encodePagedItems, mergePagedItems, parseJsonRecord, revertPagedValue } from "./jsonMerge.js";
import { MEDIA_URL_PREFIX, isMediaId } from "./mediaRefs.js";

export const PAGE_IMAGES_VERSION = 1;
export const PAGE_IMAGES_ATTRIBUTE = "page_images";
export const PAGE_STICKERS_ATTRIBUTE = "page_stickers";
/** A picture is never smaller than this on a side (page units). */
export const PAGE_IMAGE_MIN_SIDE = 40;
export const PAGE_IMAGE_DEFAULT_WIDTH = 360;
/** A person cannot add more than this to one page. It limits adding only: what is stored (two devices' additions merged can
 *  be more) is read, merged and saved whole. */
export const PAGE_IMAGES_MAX_PER_PAGE = 100;
/** The same for placed stickers, counted apart from the pictures. */
export const PAGE_STICKERS_MAX_PER_PAGE = 100;
export const PAGE_IMAGE_ALT_MAX = 120;

export type PageImage = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** `/api/media/<id>`; "" for a placed sticker (it has `art`). */
  src: string;
  alt: string;
  /** Degrees clockwise about the middle; absent: upright. */
  rot?: number;
  /** Reserved (an effect); kept as it is. */
  fx?: unknown;
  /** A placed sticker's own content (placedSticker.ts readStickerArt reads it). */
  art?: Record<string, unknown>;
  /** ISO time of the last edit of this picture. */
  updated_at: string;
};
export type PageImagesPage = { images: PageImage[] };
export type PageImagesDoc = { v: 1; pages: Record<string, PageImagesPage> };

export type PageImagesConflict = { pageKey: string; id: string };
export type PageImagesMergeResult = { value: string; conflicts: PageImagesConflict[] };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const emptyPageImages = (): PageImagesDoc => ({ v: 1, pages: {} });

/** Whether `src` is a stored picture's address: `/api/media/<media id>`, nothing before or after. */
export function isPageImageSrc(src: unknown): src is string {
  return typeof src === "string" && src.startsWith(MEDIA_URL_PREFIX) && isMediaId(src.slice(MEDIA_URL_PREFIX.length));
}

/** A turn as stored: degrees in [0, 360); undefined for upright or not a number. */
export function normalRotation(value: unknown): number | undefined {
  if (!finite(value)) return undefined;
  const turned = ((value % 360) + 360) % 360;
  return turned === 0 ? undefined : turned;
}

/** The box around a picture as it looks: turned `rot` degrees about its middle. What takes up room on a page is this, not x / y / w / h. */
export function turnedBounds({ x, y, w, h, rot }: { x: number; y: number; w: number; h: number; rot?: number }): { minX: number; minY: number; maxX: number; maxY: number } {
  const a = ((rot ?? 0) * Math.PI) / 180;
  // Rounded to a millionth of a unit: a quarter turn must not leave an edge at 179.99999999999997.
  const exact = (n: number) => Math.round(n * 1e6) / 1e6;
  const half = { x: exact((Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2), y: exact((Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2) };
  return { minX: x + w / 2 - half.x, minY: y + h / 2 - half.y, maxX: x + w / 2 + half.x, maxY: y + h / 2 + half.y };
}

/** A placed sticker: an entry that carries its content instead of an address. */
export const isPageSticker = (image: Pick<PageImage, "art">): boolean => isRecord(image.art);

/** One stored picture or sticker repaired to a usable one, or null when it has
 *  no id, or neither content of its own nor an address of ours. Fields this
 *  version does not know stay on it; `art` is kept as stored (whoever draws it
 *  checks it: a newer version's is shown as a grey box, never dropped). */
function readImage(raw: unknown): PageImage | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id === "") return null;
  const sticker = isRecord(raw.art);
  if (!sticker && !isPageImageSrc(raw.src)) return null;
  const image: PageImage = {
    ...raw,
    id: raw.id,
    x: finite(raw.x) ? raw.x : 0,
    y: finite(raw.y) ? raw.y : 0,
    w: finite(raw.w) ? Math.max(PAGE_IMAGE_MIN_SIDE, raw.w) : PAGE_IMAGE_DEFAULT_WIDTH,
    h: finite(raw.h) ? Math.max(PAGE_IMAGE_MIN_SIDE, raw.h) : PAGE_IMAGE_DEFAULT_WIDTH,
    src: sticker ? "" : (raw.src as string),
    alt: typeof raw.alt === "string" ? cutToGraphemes(raw.alt, PAGE_IMAGE_ALT_MAX) : "",
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "",
  };
  const rot = normalRotation(raw.rot);
  if (rot === undefined) delete image.rot; else image.rot = rot;
  return image;
}

/** A page's list in the order it is drawn and reads back: placed stickers over the pictures, each kind in its own order. */
export const stickersOnTop = (images: readonly PageImage[]): PageImage[] =>
  [...images.filter((image) => !isPageSticker(image)), ...images.filter(isPageSticker)];

/** The entries of a stored value, or of the one list joinPagePictures makes; empty for none or an unreadable value.
 *  Malformed entries are repaired or dropped; unknown fields are kept. */
export function decodePageImages(raw: string | null | undefined): PageImagesDoc {
  return (decodePagedItems(raw, "images", readImage) as PageImagesDoc | null) ?? emptyPageImages();
}

/** The stored form: pages without entries left out, so a note whose pictures were all removed stores almost nothing. */
export function encodePageImages(doc: PageImagesDoc): string {
  const pages = Object.fromEntries(Object.entries(doc.pages).map(([key, page]) =>
    [key, { ...page, images: page.images.map((image) => (isPageSticker(image) ? (({ src: _none, ...sticker }) => sticker)(image) : image) as PageImage) }]));
  return encodePagedItems({ ...doc, pages }, "images", PAGE_IMAGES_VERSION);
}

/** The one list the app works with, from a note's two stored values (pictures first, stickers over them). With no stickers
 *  stored it is the pictures' value as it is. */
export function joinPagePictures(images: string | null | undefined, stickers: string | null | undefined): string | null {
  if (!stickers) return images ?? null;
  const pictures = decodePageImages(images), placed = decodePageImages(stickers);
  const pages: PageImagesDoc["pages"] = { ...pictures.pages };
  for (const [key, page] of Object.entries(placed.pages)) pages[key] = { ...pages[key], images: stickersOnTop([...(pages[key]?.images ?? []), ...page.images]) };
  const joined = encodePageImages({ ...placed, ...pictures, pages });
  // A newer version's value stays one: the list opens read-only, and neither attribute is written.
  const newer = [images, stickers].find((raw) => isPageImagesReadOnly(raw));
  return newer ? JSON.stringify({ ...JSON.parse(joined), v: parseJsonRecord(newer)!.v }) : joined;
}

/** The two stored values of the one list. */
export function splitPagePictures(joined: string | null | undefined): { page_images: string; page_stickers: string } {
  const doc = decodePageImages(joined);
  const only = (kept: (image: PageImage) => boolean) => encodePageImages({ ...doc, pages: Object.fromEntries(Object.entries(doc.pages).map(([key, page]) => [key, { ...page, images: page.images.filter(kept) }])) });
  return { page_images: only((image) => !isPageSticker(image)), page_stickers: only(isPageSticker) };
}

/** Written by a newer version that this one must not edit (it would drop what
 *  it does not understand): show it, never save it. */
export function isPageImagesReadOnly(raw: string | null | undefined): boolean {
  const version = parseJsonRecord(raw)?.v;
  return finite(version) && version > PAGE_IMAGES_VERSION;
}

export const pageImagesOf = (doc: PageImagesDoc, pageKey: string): readonly PageImage[] => doc.pages[pageKey]?.images ?? [];

// ── Three-way merge ────────────────────────────────────────────────────────

/** Merge a save of the pictures into what is stored. `base` is the value the
 *  incoming save was made from; `stored` the current one, which another device
 *  may have changed since. Pure and deterministic. */
export function mergePageImages(base: string | null | undefined, stored: string | null | undefined, incoming: string): PageImagesMergeResult {
  const b = decodePageImages(base), s = decodePageImages(stored), i = decodePageImages(incoming);
  const { pages, conflicts } = mergePagedItems(b, s, i, "images");
  return { value: encodePageImages({ ...s, ...i, v: 1, pages }), conflicts };
}

/** What a merge conflict reverts to: `merged` with only the pictures both sides
 *  changed (`conflicts`) taken back from `overridden` — swapped, removed when
 *  that side had none, or re-added when only it had it. Merging the result over
 *  the pictures as they are now (base = `merged`) re-applies just those. */
export function revertPageImagesConflicts(merged: string, overridden: string, conflicts: readonly PageImagesConflict[]): string {
  return revertPagedValue(merged, overridden, conflicts, { decode: decodePageImages, encode: encodePageImages, listKey: "images" });
}
