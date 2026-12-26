// What a Markdown export does with each kind of data a note keeps beside its
// text: one row per attribute key. The export (exportZip.ts), the pictures
// (exportInk.ts) and the left-out report (exportLeftOut.ts) read it, and
// guards/exportFates.guard.test.ts fails for a key that has no row.

import { PUBLISHED_ATTR_KEY, TASK_ATTR } from "@onden/markdown";
import { PLACE_ATTR, NOTE_PAGES_ATTR, PDF_LINES_ATTR, PDF_TEXT_ATTR } from "@onden/markdown/contract";
import { INK_PAGE_ATTRS } from "@onden/markdown/ink";
import { PAGE_IMAGES_ATTRIBUTE, PAGE_STICKERS_ATTRIBUTE } from "@onden/markdown/page-images";
import { PAGE_TEXT_ATTRIBUTE } from "@onden/markdown/page-text";
import { SCHEDULE_ATTR } from "@onden/markdown/note-schedule";
import { SPLIT_HINT_OFF_ATTR } from "@onden/markdown/note-split";

/** A line of the left-out report that comes from a note's own data. */
export type LeftOutKind = "canvases" | "taskDates" | "highlights" | "marks" | "schedule";

type ExportFate =
  /** In the note's frontmatter (a `_` key: in the export's own words, such as `publish: false` or `location`). */
  | "property"
  /** Drawn into an SVG picture under attachments/ (exportInk.ts noteInkFiles). */
  | "picture"
  /** The files it names are copied, and linked after the text (exportInk.ts noteFileLinks). */
  | "files"
  /** Made from something that is exported. */
  | "rebuilt"
  /** The app's own mark: nothing a person wrote. */
  | "bookkeeping"
  /** Not carried: counted in the left-out report. */
  | { listed: LeftOutKind };

const row = (keys: readonly string[], fate: ExportFate) => Object.fromEntries(keys.map((key) => [key, fate]));

export const EXPORT_FATES: Readonly<Record<string, ExportFate>> = {
  ...row(INK_PAGE_ATTRS, "picture"),
  ...row([PAGE_TEXT_ATTRIBUTE], "picture"),
  // Placed stickers are drawn on their page, with the pictures inside them.
  ...row([PAGE_STICKERS_ATTRIBUTE], "picture"),
  // Strokes are drawn; the text and area highlights in it (and in a PDF's `ink_data`) are listed as "highlights".
  ...row(["pdf_annotations"], "picture"),
  ...row([PAGE_IMAGES_ATTRIBUTE, NOTE_PAGES_ATTR], "files"),
  ...row([PDF_TEXT_ATTR, PDF_LINES_ATTR], "rebuilt"),
  ...row(["pdf_url", "pdf_page", "sketch_data", "slides_data", PUBLISHED_ATTR_KEY, PLACE_ATTR], "property"),
  ...row(["_pinned", "_color"], { listed: "marks" }),
  ...row(Object.values(SCHEDULE_ATTR), { listed: "schedule" }),
  ...row(["_canvas_sections"], { listed: "canvases" }),
  ...row(["_captured", SPLIT_HINT_OFF_ATTR, "_tpl_origin", "_rss_guid", "_rss_url", "_rss_published_at", "_rss_source", "_rss_kind"], "bookkeeping"),
  // The old home of review progress: migration 092 copied it into `review_states`, which the left-out report counts itself.
  ...row(["_review_state"], "bookkeeping"),
  ...row(["_published_by_parent", "_block_autotag", "_pack_via_approval", "_twin_of", "_twin_shown_in", "_workspace_config"], "bookkeeping"),
  // A task line's checkbox carries its status; a standalone task's line carries every field (taskListFile.ts).
  // `_task_due` is the older name of `_task_when`.
  ...row([...Object.values(TASK_ATTR), "_task_due"], { listed: "taskDates" }),
  [TASK_ATTR.status]: "property",
  // The app's own stamps: when a task was ticked off, and which class slot and day a note was opened for. Neither is a
  // date the person set.
  ...row([TASK_ATTR.doneAt, SCHEDULE_ATTR.classNote], "bookkeeping"),
};

/** The keys the table lists under `kind`. */
export const keysListedAs = (kind: LeftOutKind): string[] =>
  Object.entries(EXPORT_FATES).filter(([, fate]) => typeof fate === "object" && fate.listed === kind).map(([key]) => key);
