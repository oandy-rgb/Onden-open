// An Excalidraw library file (`.excalidrawlib`) → "these stickers, these things left out" (stickers proposal §7). Pure: no screen, no saving, no
// network. Nothing a file names is ever fetched: a library carries no picture data, pictures are left out, and only plain colours are taken. An item's
// elements go through elementsToInk (the drawing import's conversion) at the drawing's own size.
//
//   if (file.size > STICKER_IMPORT_LIMITS.fileBytes) …                  // refused before it is read
//   const read = readStickerLibrary(await file.text(), file.name);
//   read.ok ? read.items : read.problem
//
// Both forms of the format: `libraryItems: [{ id, name?, created?, elements }]`, and the older `library: [elements[]]` (no ids: an item is then
// named by a hash of its elements, so the same file still gives the same stickers).

import { cutToCodePoints, isHexColor, normalizeHexColor } from "@onden/markdown";
import { storableText } from "@onden/markdown/contract";
import { STICKER_IMPORT_LIMITS, STICKER_LIMITS, decodeSticker, hash53, stickerWriteProblem, type StickerContent } from "@onden/markdown/ink";
import { stickerContentOf } from "../../lib/ink";
import { elementsToInk, pointsMade, type ExcalidrawElement, type ExcalidrawSkip } from "./excalidrawElements";

/** One item of the library. `content` is null when nothing of it can be kept; `skipped` says what was left out or changed. */
export type LibraryItem = { key: string; name: string; created?: number; content: StickerContent | null; skipped: ExcalidrawSkip[] };
export type LibraryProblem = "not-a-library" | "damaged" | "empty" | "too-many";
export type LibraryRead =
  | { ok: true; /** The library's identity: the file's `source`, else its name. */ library: string; setName: string; items: LibraryItem[] }
  | { ok: false; problem: LibraryProblem };

/** An item beyond these is not converted, and a file stops being converted at FILE_POINTS_MAX: the cost is judged from the elements BEFORE the
 *  work (pointsMade: a turned shape or a sharp line is filled in with points), so a small file cannot freeze the screen. */
const ELEMENTS_MAX = 2000;
const ITEM_POINTS_MAX = 20_000;
const FILE_POINTS_MAX = 300_000;
/** Excalidraw offers line widths 1, 2 and 4, and text up to a few dozen: far more would paint over the page it is placed on. */
const STROKE_WIDTH_MAX = 16;
const FONT_SIZE_MAX = 200;
export const TOO_BIG = "too big to be a sticker";
export const TOO_MUCH = "the library holds too much to convert at once";

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const cut = (text: string, max: number) => cutToCodePoints(storableText(text), max);
const positive = (v: unknown, max: number, otherwise: number) => (typeof v === "number" && v > 0 ? Math.min(v, max) : otherwise);

/** A colour kept only when it is a plain one: anything else (an address, a function) falls back to the default. */
function plainColor(value: unknown): string | undefined {
  if (value === "transparent") return value;
  const hex = typeof value === "string" ? normalizeHexColor(value) : null;
  return hex && isHexColor(hex) ? hex : undefined;
}

/** A text's box is at least as wide as its longest line (a wide character a full em, others about half), so it does not wrap past the sticker. */
function textFields(raw: Record<string, unknown>): Partial<ExcalidrawElement> {
  if (raw.type !== "text") return {};
  const text = typeof raw.text === "string" ? raw.text : typeof raw.originalText === "string" ? raw.originalText : null;
  if (text === null) return {};
  const size = positive(raw.fontSize, FONT_SIZE_MAX, 20);
  const longest = Math.max(...storableText(text).split("\n").map((line) => Array.from(line).reduce((sum, ch) => sum + (ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.55), 0)));
  return { text: storableText(text), fontSize: size, width: Math.max(typeof raw.width === "number" ? raw.width : 0, longest * size) };
}

/** The library's own tidying of an element (plain colours, a bounded line width, a text box wide enough). Done ONCE per element: the cost
 *  estimate and the conversion both take its result, so they judge the same element. */
const tidied = (raw: Record<string, unknown>): ExcalidrawElement => ({
  ...raw, strokeColor: plainColor(raw.strokeColor), backgroundColor: plainColor(raw.backgroundColor),
  strokeWidth: positive(raw.strokeWidth, STROKE_WIDTH_MAX, 2), ...textFields(raw),
});

/** The widest and tallest reach of a converted item's points and boxes, before anything measures it with `Math.min(...)` over them all. */
const sane = (values: number[]) => values.every((n) => Number.isFinite(n) && Math.abs(n) <= STICKER_LIMITS.side * 10);

const nothing = (reason: string) => ({ content: null, skipped: [{ type: "item", count: 1, reason }] });

function convert(list: readonly ExcalidrawElement[]): { content: StickerContent | null; skipped: ExcalidrawSkip[] } {
  const page = elementsToInk(list, {}, { fit: "natural" });
  const numbers = [...page.strokes.flatMap((s) => s.points.flat()), ...page.shapes.flatMap((s) => [...s.start, ...s.end]), ...page.boxes.flatMap((b) => [b.x, b.y, b.w, b.size])];
  if (!sane(numbers)) return nothing(TOO_BIG);
  const clip = stickerContentOf({ ink: { strokes: page.strokes, shapes: page.shapes }, layers: { texts: page.boxes.map(({ x, y, w, text, size, color, align }) => ({ x, y, w, text, size, color, align })), images: [] } });
  if (!clip) return { content: null, skipped: page.skipped };
  // a single level or upright line has no height or width of its own: give the sticker a side to be measured and scaled by
  const box = { w: Math.max(1, clip.box.w), h: Math.max(1, clip.box.h) };
  const content = decodeSticker({ v: 1, box, ink: clip.ink, texts: clip.texts, images: [] });
  if (!content || stickerWriteProblem(content)) return { content: null, skipped: [...page.skipped, ...nothing(TOO_BIG).skipped] };
  return { content, skipped: page.skipped };
}

const contentKey = (elements: unknown): string => hash53(JSON.stringify(elements)).map((n) => n.toString(16).padStart(8, "0")).join("");

export function readStickerLibrary(text: string, fileName: string): LibraryRead {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { ok: false, problem: "damaged" }; }
  if (!record(data) || data.type !== "excalidrawlib") return { ok: false, problem: "not-a-library" };
  const raw = Array.isArray(data.libraryItems) ? data.libraryItems : Array.isArray(data.library) ? data.library : null;
  if (!raw) return { ok: false, problem: "damaged" };
  if (raw.length === 0) return { ok: false, problem: "empty" };
  if (raw.length > STICKER_IMPORT_LIMITS.items) return { ok: false, problem: "too-many" };

  const seen = new Set<string>();
  const items: LibraryItem[] = [];
  let spent = 0;
  for (const entry of raw) {
    const elements = Array.isArray(entry) ? entry : record(entry) && Array.isArray(entry.elements) ? entry.elements : null;
    if (!elements) return { ok: false, problem: "damaged" };
    const item = record(entry) ? entry : {};
    const id = typeof item.id === "string" && storableText(item.id) ? cut(item.id, 100) : contentKey(elements);
    // the same id twice in one file: the second is told apart by what it holds
    const key = seen.has(id) ? `${id}#${contentKey(elements)}` : id;
    if (seen.has(key)) continue;
    seen.add(key);
    const raws = elements.filter(record);
    let converted: ReturnType<typeof convert>;
    // an element of the wrong shape (a text that is a number, …) spoils its item, not the file
    try {
      const list = raws.length > ELEMENTS_MAX ? [] : raws.map(tidied);
      const points = raws.length > ELEMENTS_MAX ? Infinity : list.reduce((sum, el) => sum + pointsMade(el, "natural"), 0);
      if (points > ITEM_POINTS_MAX) converted = nothing(TOO_BIG);
      else if (spent + points > FILE_POINTS_MAX) converted = nothing(TOO_MUCH);
      else { spent += points; converted = convert(list); }
    } catch { converted = nothing("this item is damaged"); }
    items.push({
      key, name: cut(typeof item.name === "string" ? item.name.trim() : "", STICKER_LIMITS.nameChars),
      ...(typeof item.created === "number" && Number.isFinite(item.created) ? { created: item.created } : {}),
      ...converted,
    });
  }
  const library = typeof data.source === "string" && data.source ? data.source : fileName;
  return { ok: true, library: cut(library, STICKER_IMPORT_LIMITS.sourceChars), setName: cut(fileName.replace(/\.excalidrawlib$/i, "").trim(), STICKER_LIMITS.nameChars), items };
}
