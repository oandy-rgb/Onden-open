// A sticker's content (`stickers.content`, docs/architecture/proposals/stickers-2026-12-06.md §1.3): a small piece of a handwriting page — strokes,
// shapes, text boxes and pictures — in page units relative to the sticker's top-left corner. One module for the app (saving, and later placing)
// and the server (the save's limits, and the receive check of a change bundle).
//
//   { v: 1, box: { w, h }, ink: { strokes: InkStroke[], shapes: InkShape[] }, texts: [{ x, y, w, text, size, color, align }],
//     images: [{ x, y, w, h, hash, type, alt }], features?: string[], requires?: string[] }
//
// The strokes, shapes and text boxes are the handwriting page's own records, read by the SAME readers (inkFormat.ts asStroke / asShape, pageText.ts
// readTextBoxFields); only the outer `v`, `box` and `images` are this module's (guard: test/guards/stickerFields.guard.test.ts). A text box has no id
// or edit time (the paste mints them). A picture names its stored bytes by their sha-256 and type, not by a media file name: the name is random on
// each device, the hash is the same everywhere (the key "fetch attachments by hash" will use).
//
// Format evolution (the ink format's rules, ink.ts header): a field of any level this version does not know is kept as it is, so a sticker saved by a
// newer version comes back unchanged; an unknown tool or shape kind is kept (drawn as a pen / not drawn). A sticker whose `v` is newer than this
// version, or whose `requires` names something this version does not know, cannot be PLACED here (placing it would drop what it means).
//
// Two kinds of checks, on purpose different:
//   stickerWriteProblem   the limits of a save on this version (size, strokes, pictures). A later version may raise them.
//   stickerReceiveProblem what every honest version ever wrote holds (a change bundle's receive check, spine/stampedMerge/dbUnits.ts checkSticker):
//                         shapes only, never the limits, so a node never refuses forever what a newer node wrote within its larger limits.

import { asShape, asStroke, isKnownShapeKind, isRecord, type InkShape, type InkStroke } from "./inkFormat.js";
import { readTextBoxFields, type PageTextBox } from "./pageText.js";
import { MEDIA_TYPES, STICKER_IMAGE_EXTS } from "./mediaTypes.js";
import { drawnWithin } from "./stickerBounds.js";

const STICKER_VERSION = 1;
/** The features this version understands in a sticker's `requires`. */
const STICKER_KNOWN_FEATURES: readonly string[] = [];
/** The limits of a save (§1.3). Checked where a sticker is written, never where one is received. */
export const STICKER_LIMITS = {
  /** The content as JSON, in UTF-8 bytes. */
  contentBytes: 256 * 1024,
  strokes: 2000,
  images: 4,
  /** The widest or tallest a sticker is, and how far a point may lie outside its box, in page units. */
  side: 100_000,
  outside: 400,
  /** The thickest line and the largest text: beyond these one small sticker paints over a whole page. */
  penSize: 200,
  textSize: 200,
  /** A sticker's name and its set's name, in characters (code points). */
  nameChars: 80,
} as const;
/** The limits of one import of a sticker library file: the file as chosen (checked before it is read), its items, and what is sent to save them. */
export const STICKER_IMPORT_LIMITS = {
  fileBytes: 8 * 1024 * 1024,
  items: 500,
  /** A library's identity (its `source` or file name), and an item's, in characters. */
  sourceChars: 300,
  keyChars: 200,
  /** All the chosen stickers' content together, as JSON, in UTF-8 bytes. */
  totalBytes: 8 * 1024 * 1024,
} as const;
/** The types a sticker's picture may have: the MIME types of mediaTypes.ts STICKER_IMAGE_EXTS. */
const STICKER_IMAGE_TYPES: readonly string[] = [...new Set(STICKER_IMAGE_EXTS.map((ext) => MEDIA_TYPES[ext]!.mime))];
/** The type a stored picture's extension gives (".jpg" → its MIME type), or null for one a sticker cannot hold. */
export const stickerImageTypeOf = (ext: string): string | null => (STICKER_IMAGE_EXTS.includes(ext.toLowerCase()) ? MEDIA_TYPES[ext.toLowerCase()]!.mime : null);
/** The extensions a picture of `type` may be stored under (a JPEG as two). */
export const stickerImageExts = (type: string): string[] => STICKER_IMAGE_EXTS.filter((ext) => MEDIA_TYPES[ext]!.mime === type);

/** A text box of a sticker: a page text box without its id and edit time. */
type StickerText = Omit<PageTextBox, "id" | "updated_at">;
type StickerImage = { x: number; y: number; w: number; h: number; hash: string; type: string; alt: string };
export type StickerContent = {
  v: number;
  /** The sticker's outer size (page units): what placing centres and scales by. */
  box: { w: number; h: number };
  ink: { strokes: InkStroke[]; shapes: InkShape[] };
  texts: StickerText[];
  images: StickerImage[];
  features?: string[];
  requires?: string[];
};

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const stringList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

function readImage(raw: unknown): StickerImage | null {
  if (!isRecord(raw) || typeof raw.hash !== "string" || !SHA256_HEX.test(raw.hash) || typeof raw.type !== "string") return null;
  if (![raw.x, raw.y, raw.w, raw.h].every(finite) || (raw.w as number) <= 0 || (raw.h as number) <= 0) return null;
  return { ...raw, x: raw.x as number, y: raw.y as number, w: raw.w as number, h: raw.h as number, hash: raw.hash, type: raw.type, alt: typeof raw.alt === "string" ? raw.alt : "" };
}

/** A stored content, read field by field: unreadable strokes, shapes, boxes and pictures are left out, every field this version does not know is kept.
 *  Null when it is not a sticker at all (not an object, no `box`). */
export function decodeSticker(raw: unknown): StickerContent | null {
  const value = typeof raw === "string" ? safeParse(raw) : raw;
  if (!isRecord(value) || !isRecord(value.box) || !finite(value.box.w) || !finite(value.box.h)) return null;
  const ink = isRecord(value.ink) ? value.ink : {};
  const out: StickerContent = {
    ...value,
    v: Number.isInteger(value.v) && (value.v as number) > 0 ? (value.v as number) : STICKER_VERSION,
    box: { ...value.box, w: Math.max(0, value.box.w), h: Math.max(0, value.box.h) },
    ink: {
      ...ink,
      strokes: (Array.isArray(ink.strokes) ? ink.strokes : []).map(asStroke).filter((s): s is InkStroke => s !== null),
      shapes: (Array.isArray(ink.shapes) ? ink.shapes : []).map(asShape).filter((s): s is InkShape => s !== null),
    },
    texts: (Array.isArray(value.texts) ? value.texts : []).filter(isRecord).map((t) => readTextBoxFields(t)),
    images: (Array.isArray(value.images) ? value.images : []).map(readImage).filter((i): i is StickerImage => i !== null),
  };
  for (const key of ["features", "requires"] as const) {
    const list = stringList(value[key]);
    if (list) out[key] = list; else delete out[key];
  }
  return out;
}

function safeParse(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return null; }
}

/** The stored form. */
export const encodeSticker = (content: StickerContent): string => JSON.stringify(content);

/** What a sticker needs that this version does not have: a newer `v`, or names in `requires` it does not know. Empty: it can be placed here. */
function stickerUnknownRequirements(content: Pick<StickerContent, "v" | "requires">): string[] {
  const missing = (content.requires ?? []).filter((name) => !STICKER_KNOWN_FEATURES.includes(name));
  return content.v > STICKER_VERSION ? [`v${String(content.v)}`, ...missing] : missing;
}
/** Whether this version can place it (the sticker panel asks this; a save refuses what it could not place). */
export const canPlaceSticker = (content: Pick<StickerContent, "v" | "requires">): boolean => stickerUnknownRequirements(content).length === 0;

/** Characters (code points) of a name, as the limits count them. */
export const stickerNameLength = (name: string): number => Array.from(name).length;

/** Why this version must not save `content` (its limits), or null. `content` is what decodeSticker gave. */
export function stickerWriteProblem(content: StickerContent): string | null {
  // a shape kind only a newer version draws: nothing here can say what it covers
  if (!canPlaceSticker(content) || !content.ink.shapes.every((shape) => isKnownShapeKind(shape.kind))) return "sticker_needs_newer_version";
  if (content.ink.strokes.length + content.ink.shapes.length + content.texts.length + content.images.length === 0) return "sticker_empty";
  if (content.ink.strokes.length > STICKER_LIMITS.strokes) return "sticker_too_many_strokes";
  if (content.images.length > STICKER_LIMITS.images) return "sticker_too_many_images";
  if (new TextEncoder().encode(encodeSticker(content)).length > STICKER_LIMITS.contentBytes) return "sticker_too_large";
  if (!drawnWithin(content, STICKER_LIMITS)) return "sticker_out_of_range";
  return null;
}

/** What every honest version of Onden ever wrote as a sticker's content holds; the reason it does not, or null. The receive check of a change bundle:
 *  shapes only, never a limit (see the header). */
export function stickerReceiveProblem(value: unknown): string | null {
  if (!isRecord(value)) return "a sticker's content is not an object";
  if (!Number.isInteger(value.v) || (value.v as number) < 1) return "a sticker's version is not a positive whole number";
  if (!isRecord(value.box) || ![value.box.w, value.box.h].every((n) => finite(n) && n >= 0)) return "a sticker's box is not two sizes";
  if (!isRecord(value.ink) || !Array.isArray(value.ink.strokes) || !Array.isArray(value.ink.shapes)) return "a sticker's ink is not strokes and shapes";
  if (!Array.isArray(value.texts)) return "a sticker's texts are not a list";
  if (!Array.isArray(value.images)) return "a sticker's pictures are not a list";
  for (const image of value.images) {
    if (!isRecord(image) || typeof image.hash !== "string" || !SHA256_HEX.test(image.hash)) return "a sticker's picture is not named by a sha-256";
    if (typeof image.type !== "string" || !STICKER_IMAGE_TYPES.includes(image.type)) return "a sticker's picture has a type no version stores";
  }
  return null;
}
