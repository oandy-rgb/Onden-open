// "Data can always be taken out" (docs/decisions/product-principles.md): every kind of content a note can hold, and what each export the product
// offers does with it. The one list; exportCompleteness.integration.test.ts builds the content through the real API, runs every export and
// holds each cell of this table to its word.
//
//   "present"          the content is in the output, in a form a person can use again (the full backups: a restore brings it back too)
//   { lost: reason }   on purpose and said in plain words: the export does not carry it. The test checks it is really absent, so a loss that
//                      was fixed has to leave the list (guards/exportKnownLosses.guard.test.ts: the list only shrinks)
//   { broken: reason } a promise that is not kept: the test pins today's behaviour with `it.fails` (a fix turns it red until the entry goes)
//
// Scope: what a note holds. Data a module keeps beside notes (RSS subscriptions, external calendar subscriptions) is not a row here: a backup
// carries it as `extras` or lists it as a gap in backupCoverage.ts, and the Markdown export does not (backup-move.md).
//
// Anyone adding a way to hold content in a note answers here "does each export carry it?". `SIDECAR_FIELD_KIND` ties the list to the code: a new
// field of the backup's per-note sidecar is a compile error until it is assigned to a kind.

import type { BackupNote } from "../../services/backupArchive.js";

export const EXPORTS = ["markdownZip", "singleNote", "fullBackup", "backupWithHistory"] as const;
export type ExportName = (typeof EXPORTS)[number];
export const EXPORT_LABEL: Record<ExportName, string> = {
  markdownZip: "export all as Markdown (GET /api/export/markdown.zip)",
  singleNote: "export one note as Markdown (POST /api/nodes/:id/export-preview)",
  fullBackup: "full backup (GET /api/backup/full.zip)",
  backupWithHistory: "backup with history (GET /api/backup/full.zip?history=1)",
};

export type Verdict = "present" | { lost: string } | { broken: string };
type Row = { label: string; verdicts: Record<ExportName, Verdict> };

const ALL: Record<ExportName, Verdict> = { markdownZip: "present", singleNote: "present", fullBackup: "present", backupWithHistory: "present" };
const only = (over: Partial<Record<ExportName, Verdict>>): Record<ExportName, Verdict> => ({ ...ALL, ...over });
const lost = (reason: string): Verdict => ({ lost: reason });
const NOT_A_VAULT_FILE = "a folder of .md files has no place for it; the left-out report in the archive says so and points to the full backup";

const TAG_NOT_IN_A_NOTE = "a single note's file does not carry the definition of a tag on it; the full backup does";
const TAG_DEFINITION_NOT_A_VAULT_FILE = "a tag's fields and views have no place in a folder of .md files; the full backup carries them";

export const CONTENT_KINDS: Record<string, Row> = {
  title: { label: "title", verdicts: ALL },
  body: { label: "body text", verdicts: ALL },
  tag: { label: "tags on a note", verdicts: ALL },
  attribute: { label: "a free-form attribute (key and value)", verdicts: ALL },
  task: { label: "a task written as a line of the note", verdicts: ALL },
  link: { label: "a [[link]] to another note", verdicts: ALL },
  edge: { label: "a typed link made by hand (edge)", verdicts: only({ markdownZip: lost("typed links are written as links only where an attribute names the note; the type itself has no place in a .md file"), singleNote: lost("same as the archive: the type of a hand-made link has no place in a .md file") }) },
  image: { label: "an image attachment", verdicts: only({ singleNote: lost("a single file has no attachments folder; its link keeps the server address") }) },
  ink: { label: "handwriting (ink)", verdicts: only({ markdownZip: lost("handwriting becomes an SVG picture next to the note; the strokes are not editable again"), singleNote: lost("handwriting is not in a single note's Markdown (the archive has it as a picture)") }) },
  position: { label: "where a note sits on the graph / whiteboard", verdicts: only({ markdownZip: lost(NOT_A_VAULT_FILE), singleNote: lost(NOT_A_VAULT_FILE) }) },
  slides: { label: "slides layout (slides_data)", verdicts: ALL },
  reviewCard: { label: "a note made into a review card", verdicts: only({ markdownZip: lost("review progress is the person's own state, not a note's content"), singleNote: lost("review progress is the person's own state, not a note's content") }) },
  pdfPages: { label: "a note's list of PDF pages (note_pages)", verdicts: only({ markdownZip: lost("the page list of a handwriting or PDF note is not Markdown; pages with ink come out as pictures"), singleNote: lost("the page list of a handwriting or PDF note is not Markdown") }) },
  math: { label: "a math formula", verdicts: ALL },
  table: { label: "a table", verdicts: ALL },
  embed: { label: "an embed (![[note]])", verdicts: ALL },
  blockId: { label: "a block id (^id)", verdicts: only({ fullBackup: { broken: "a restore takes the typed ^id out of the paragraph although the archive file still has it" } }) },
  excerpt: { label: "an excerpt (a quote with its source line)", verdicts: ALL },
  version: { label: "an earlier version of the text", verdicts: only({ markdownZip: lost("version history is only in a backup made with history"), singleNote: lost("version history is only in a backup made with history"), fullBackup: lost("version history is only in a backup made with history") }) },
  tagField: { label: "a field a tag defines (tag schema)", verdicts: only({ markdownZip: lost(TAG_DEFINITION_NOT_A_VAULT_FILE), singleNote: lost(TAG_NOT_IN_A_NOTE) }) },
  tagView: { label: "a saved view of a tag", verdicts: only({ markdownZip: lost(TAG_DEFINITION_NOT_A_VAULT_FILE), singleNote: lost(TAG_NOT_IN_A_NOTE) }) },
  tagDescription: { label: "a tag's description", verdicts: only({ singleNote: lost(TAG_NOT_IN_A_NOTE) }) },
  tagDescriptionVersion: { label: "an earlier version of a tag's description", verdicts: only({ markdownZip: lost("version history is only in a backup made with history"), singleNote: lost(TAG_NOT_IN_A_NOTE), fullBackup: lost("version history is only in a backup made with history") }) },
  trashedNote: { label: "a note in the trash", verdicts: only({ markdownZip: lost("the trash stays out of a vault; the left-out report counts it"), singleNote: lost("a note in the trash is not exported on its own") }) },
};

/** Every field of a note's backup sidecar belongs to a kind above (or is structure only): a field nobody assigned fails the build. */
export const SIDECAR_FIELD_KIND: Record<keyof BackupNote, string> = {
  id: "structure", node_type: "structure", title: "title", slug: "structure", parent_id: "structure", space_id: "structure", hidden: "structure",
  order_key: "structure", sort_order: "structure", source_type: "structure", created_at: "structure", updated_at: "structure", deleted_at: "trashedNote",
  markdown: "body", presentation: "structure", attributes: "attribute", tags: "tag", file: "structure", media: "image", tag: "structure", views: "structure",
  task: "task", edges: "edge", positions: "position", anchors: "blockId", link_bindings: "link", wikilinks: "link", pointers: "structure", review_card: "reviewCard",
};

export function lostCells(): string[] {
  return Object.entries(CONTENT_KINDS).flatMap(([kind, row]) => EXPORTS.filter((e) => typeof row.verdicts[e] === "object" && "lost" in (row.verdicts[e] as object)).map((e) => `${kind}|${e}`)).sort();
}
export function brokenCells(): string[] {
  return Object.entries(CONTENT_KINDS).flatMap(([kind, row]) => EXPORTS.filter((e) => typeof row.verdicts[e] === "object" && "broken" in (row.verdicts[e] as object)).map((e) => `${kind}|${e}`)).sort();
}
