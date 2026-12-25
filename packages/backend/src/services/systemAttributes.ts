// Reserved node attributes: keys starting with `_` are derived/internal and
// not user-editable — except these, which the note's own menu writes. The
// one list both PUT and DELETE /api/nodes/:id/attributes/:key check.

import { isHexColor, isSystemAttr, PUBLISHED_ATTR_KEY } from "@onden/markdown";
import { isPlaceValue, PLACE_ATTR } from "@onden/markdown/place";
import { SPLIT_HINT_OFF_ATTR } from "@onden/markdown/note-split";
import { SCHEDULE_ATTR, isClassNoteKey, isNoteScheduleValue } from "@onden/markdown/note-schedule";
import { EDITOR_STORAGE_ATTR_KEYS, NOTE_PAGES_ATTR, PDF_LINES_ATTR, PDF_TEXT_ATTR } from "@onden/markdown/contract";
import { decodeNotePages, isPdfLinesValue, storablePdfText } from "@onden/markdown/note-pages";
import { db } from "../dbKysely.js";

/** The note is on the published site (D9): the website module redeploys
 *  when it toggles. */
export const PUBLISHED_KEY = PUBLISHED_ATTR_KEY;
/** 「不發布」: the note's own exception to a space that publishes. A note made from another note (a copy, a block moved
 *  out, an import, a restore) takes this one along, or it would be public at the next publish. */
export const KEPT_OFF_SITE = { key: PUBLISHED_KEY, value: "false", value_type: "text", is_inheritable: false } as const;
export const isKeptOffSite = (attribute: { key: string; value: string }) => attribute.key === PUBLISHED_KEY && attribute.value === "false";
/** The one place that decides whether a new note made from another starts kept off the site (a copy, a block moved
 *  out, a restored copy): the mark to write, or null for none. Only 「不發布」 travels; a 「發布」 does not (the new note
 *  takes its space's default). A new way of making a note from another calls this instead of reading the flag itself. */
export const keptOffFromSource = (sourceAttributes: ReadonlyArray<{ key: string; value: string }>): typeof KEPT_OFF_SITE | null =>
  sourceAttributes.some(isKeptOffSite) ? KEPT_OFF_SITE : null;
/** keptOffFromSource for a note read from the database. */
export async function keptOffFromNote(noteId: string): Promise<typeof KEPT_OFF_SITE | null> {
  const rows = await db.selectFrom("node_attributes").select(["key", "value"]).where("node_id", "=", noteId).where("key", "=", PUBLISHED_KEY).execute();
  return keptOffFromSource(rows);
}
/** The note keeps an editor's own storage beside its text (pages, a drawing, a PDF, slides: EDITOR_STORAGE_ATTR_KEYS),
 *  whose places are written against this note's text. */
export async function keepsEditorStorage(noteId: string): Promise<boolean> {
  const row = await db.selectFrom("node_attributes").select("key")
    .where("node_id", "=", noteId).where("key", "in", [...EDITOR_STORAGE_ATTR_KEYS]).where("value", "<>", "").limit(1).executeTakeFirst();
  return row !== undefined;
}
/** The imported file began with a byte order mark: kept off the note's text, written back by the Markdown export. */
export const IMPORT_BOM_KEY = "_import_bom";
/** The note is pinned: listed first among its siblings in the sidebar. */
const PINNED_KEY = "_pinned";
/** The note's colour (a #rrggbb swatch), shown beside its title. */
const COLOR_KEY = "_color";
/** The note began as a quick capture (capture module). Set when it is created,
 *  and kept after the capture is filed under a note, so the day's captures can
 *  still be found. */
export const CAPTURED_KEY = "_captured";

// A flag is "true" or "false". For _published, 'false' is 「不發布」 and is not the same as removing it (it keeps the
// note off a space that publishes, publishedSet.ts); for the others only "true" counts.
const isFlag = (value: string) => value === "true" || value === "false";

/** `note_pages`: a list of pages this version reads, a newer version's (kept as it is, so an older server does not refuse a newer
 *  app), or empty (no list). */
const isNotePagesValue = (value: string) => { const r = decodeNotePages(value); return r.ok || r.reason === "empty" || r.reason === "newer"; };
/** `pdf_text`: `{ [pageKey]: text }`, at most PDF_TEXT_MAX_BYTES (a PDF's text is capped at ~60,000 characters). */
const PDF_TEXT_MAX_BYTES = 2_000_000;
function isPdfTextValue(value: string): boolean {
  if (value === "") return true;
  if (value.length > PDF_TEXT_MAX_BYTES) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return !!parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.values(parsed).every((v) => typeof v === "string");
  } catch { return false; }
}

const VALUE_RULES: Record<string, (value: string) => boolean> = {
  [NOTE_PAGES_ATTR]: isNotePagesValue,
  [PDF_TEXT_ATTR]: isPdfTextValue,
  /** `pdf_lines`: the same text with where it is, `{ [pageKey]: { source, lines } }` (@onden/markdown pdfLines.ts, PDF_LINES_MAX_BYTES). */
  [PDF_LINES_ATTR]: isPdfLinesValue,
  [PUBLISHED_KEY]: isFlag,
  [PINNED_KEY]: isFlag,
  [COLOR_KEY]: isHexColor,
  [CAPTURED_KEY]: isFlag,
  // The note's place (@onden/markdown place.ts): written by the place line under the title, never published.
  [PLACE_ATTR]: isPlaceValue,
  // 「不再提醒這則」 on the hint to split a very large note (@onden/markdown noteSplit.ts): on the note, so every device stops asking.
  [SPLIT_HINT_OFF_ATTR]: isFlag,
  // A note's weekly time slots and the mark on the day's class note (@onden/markdown noteSchedule.ts; the note's own info line writes both).
  [SCHEDULE_ATTR.schedule]: isNoteScheduleValue,
  [SCHEDULE_ATTR.classNote]: isClassNoteKey,
};

/** Whether a client may set or remove this key at all. */
export function isWritableAttributeKey(key: string): boolean {
  return !isSystemAttr(key) || key in VALUE_RULES;
}

/** Whether a value is acceptable for a reserved key (other keys: always). */
export function isValidSystemAttributeValue(key: string, value: string): boolean {
  return VALUE_RULES[key]?.(value) ?? true;
}

/** The value a write stores. A value that is itself JSON text (an object or a list) can name a character a database cannot
 *  hold as an escape, which looks like ordinary text at every door: a PDF's font without a character map gives U+0000. It
 *  is legal in the JSON and refused by jsonb, so the write, or a later read of it as jsonb, fails for good. Such characters
 *  are cleaned from its strings and its names (storablePdfText). Text that is not such JSON, and JSON without them, is kept
 *  byte for byte. Every writer gets it through setNodeAttribute. */
export function storedAttributeValue(value: string): string {
  if (!UNSTORABLE_IN_JSON.test(value) || !/^\s*[[{]/.test(value)) return value;
  let cleaned = false;
  const clean = (text: string) => { const next = storablePdfText(text); cleaned ||= next !== text; return next; };
  try {
    const parsed: unknown = JSON.parse(value, (_key, v: unknown) => {
      if (typeof v === "string") return clean(v);
      if (!v || typeof v !== "object" || Array.isArray(v)) return v;
      return Object.fromEntries(Object.entries(v).map(([name, child]) => [clean(name), child]));
    });
    return cleaned ? JSON.stringify(parsed) : value;
  } catch { return value; } // not JSON: text as typed
}
/** What may be an unstorable character in a JSON text: a \u0000 escape, a surrogate's escape or a surrogate itself (a pair is one too;
 *  storablePdfText leaves pairs alone). */
const UNSTORABLE_IN_JSON = /\\u(?:0000|[dD][89a-fA-F])|[\ud800-\udfff]/;

/** Reserved keys a module keeps as provenance or configuration of what it
 *  made (a feed's _rss_*, a template child's _tpl_origin, the import stamp,
 *  a board's _canvas_sections, a tag pack's approval _pack_via_approval). They change with the operation that wrote
 *  them, never on their own: an attribute undo refuses them. (Task fields,
 *  _task_*, are edited through the task route and undo like any value.) */
const MODULE_OWNED_PREFIXES = ["_rss_", "_tpl_", "_import_", "_canvas_", "_block_", "_pack_"];
export function isModuleOwnedAttributeKey(key: string): boolean {
  return MODULE_OWNED_PREFIXES.some((prefix) => key.startsWith(prefix));
}
