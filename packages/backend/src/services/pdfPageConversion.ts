// Converting the PDF notes made before `note_pages` to the shape a new PDF note has (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md
// §4, step 5 of §8). NOT run by the server by itself: scripts/convertPdfNotes.ts runs it by hand, on the one node that holds all the data
// (the server), once the owner has looked at its dry run. Other nodes take the result by sync; they never convert on their own (§4.3).
//
// An older PDF note: `pdf_url` makes its 「內容」 tab the PDF viewer, its strokes and highlights are the PDF envelope in `ink_data`, the PDF's
// text is its body. After: what @onden/markdown/note-pages pdfNoteShape says a PDF note is — the same function a new upload uses —
//   note_pages  one run of every page of the file, id "pdf" (pagesFromPdfUrl), so the page keys stay the `pdf:<n>` the strokes,
//               `page_text` and `page_images` are stored under: no stroke moves, no coordinate is recomputed
//   note_ink    the envelope's `units` (the pages in page units, the format a 「手寫」 tab stores), as a notebook with a carrier first page
//   pdf_text    the body, when nobody ever saved it (it is the text the upload read), under the run's key; the body is emptied
//   tabs        「PDF」 (handwriting) first, then the 「內容」 record: hidden, or shown second when the note has text a person saved
//   A note in the trash is converted too (it can be put back), but its body stays: a body is saved only on a live note, so its
//   「內容」 stays shown, second, with the text in it (nothing is tucked away where nobody can see it).
// The strokes are read exactly as the app shows them (@onden/markdown/ink readPdfInk): `units` while it is current, else converted from
// the older per-page fields and drawing records (an app from before page units), with the older `pdf_annotations` folded in when the
// envelope has no records of its own.
//   pdf_url, ink_data  removed
// Each note is ONE transaction of the system job "pdf-page-conversion" (spine/systemJobs.ts), through mutate with events, so it reaches every
// device by sync, shows in History, and is all or nothing: stopped half way, a note is either old or new. Rerunning finds a note by its
// shape (`pdf_url` and no `note_pages`), so a converted note is never converted twice. What it replaced is kept in pdf_page_conversions
// (migration 244) for restorePdfNote, which puts a note back as a new write, refused when the note changed since.
//
// A note is left as it is, with the reason in the report, when converting it could lose or hide something (no guessing):
//   pdf_url_from_text    `pdf_url` comes from the note's text (frontmatter or `key:: value`): the next save would derive it again
//   pdf_url_not_media    `pdf_url` is not a file of this server's media store (`note_pages` only names those)
//   file_missing         the PDF file is not in the media store: converted, both shapes would be broken
//   handwriting_off      the workspace has the handwriting module off: the 「PDF」 tab would not show
//   has_note_pages / has_note_ink / has_handwriting_tab / has_content_tab_record   the note already has part of the new shape (§4.4: reported, decided by a person)
//   ink_unreadable       `ink_data` is not JSON a drawing reads
//   ink_not_pdf          `ink_data` is a handwriting page, not a PDF envelope
//   ink_requires_newer   the envelope `requires` a feature this version cannot keep
//   has_highlights       text, area, note or picture highlights: the page layer that holds them in the new shape does not exist yet (§4.2, §11)
//   unit_in_conflict     another device's version of one of these values is waiting to be chosen (a system write never decides one)
//   note_changed         the body changed while the conversion was writing it
//   write_failed         anything else (logged)

import { sql } from "kysely";
import { randomUUID } from "node:crypto";
import {
  CONTENT_LAYOUT, HANDWRITING_LAYOUT, INK_DATA_ATTR, NOTE_INK_ATTR, NOTE_PAGES_ATTR, PDF_TEXT_ATTR,
} from "@onden/markdown/contract";
import { currentUnits, decodeInk, decodePdfInk, encodeInk, isInkReadOnly, noteDoc, withUnits, type InkPages } from "@onden/markdown/ink";
import { decodeNotePages, encodeNotePages, pagesFromPdfUrl, pdfNoteShape, pdfTextFromUploadBody, type PdfNoteShape } from "@onden/markdown/note-pages";
import { MEDIA_URL_PREFIX } from "@onden/markdown";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { mutate, runCascade } from "../spine/mutate.js";
import { systemActorFor } from "../spine/systemJobs.js";
import type { AttributeWriteSource } from "../spine/attributeSource.js";
import { sha256Hex } from "../utils.js";
import { recordAttributeChange } from "./attributeChange.js";
import { insertView, removeView, viewRecordsOf, type ViewRecord } from "./functionRefs.js";
import { bodySavedAfterCreation } from "./history/index.js";
import { mediaFiles } from "./mediaFiles.js";
import { BodyConflictError, updateNode } from "./nodeUpdate.js";
import { noteTextForJob, notesWithAttribute, storedAttributesForJob } from "./nodeReads.js";

const PDF_URL_ATTR = "pdf_url";
const LEGACY_ANNOTATIONS_ATTR = "pdf_annotations";
/** The attributes a conversion reads or writes. */
const KEYS = [PDF_URL_ATTR, INK_DATA_ATTR, LEGACY_ANNOTATIONS_ATTR, NOTE_PAGES_ATTR, NOTE_INK_ATTR, PDF_TEXT_ATTR] as const;
const CONVERT_CONTEXT = "system.pdf_page_conversion";
const RESTORE_CONTEXT = "system.pdf_page_restore";
/** The key of the converted note's PDF text: the id of its one run (the text was read for the whole file, not page by page). */
const WHOLE_RUN_TEXT_KEY = "pdf";

type PdfConversionSkip =
  | "pdf_url_from_text" | "pdf_url_not_media" | "file_missing" | "handwriting_off"
  | "has_note_pages" | "has_note_ink" | "has_handwriting_tab" | "has_content_tab_record"
  | "ink_unreadable" | "ink_not_pdf" | "ink_requires_newer" | "has_highlights"
  | "unit_in_conflict" | "note_changed" | "write_failed";

type StoredAttribute = { value: string; value_type: string; is_inheritable: boolean; source: string };

/** Everything the decision reads about one note. */
type PdfNoteState = {
  workspaceId: string;
  noteId: string;
  inTrash: boolean;
  markdown: string;
  attributes: Partial<Record<(typeof KEYS)[number], StoredAttribute>>;
  views: ViewRecord[];
  /** A person (or an AI) saved the body after the note was made: the body is theirs, not the text the upload read. */
  bodySavedByPerson: boolean;
  fileExists: boolean;
  handwritingOff: boolean;
};

/** What converting one note does (the dry run prints it; convertPdfNote writes exactly it). */
type PdfConversionPlan = {
  shape: PdfNoteShape;
  /** The `note_ink` value, null when the note has no strokes (a page without strokes has no record). */
  noteInk: string | null;
  inkPages: number;
  strokes: number;
  /** The strokes were read from the older per-page fields (`units` missing or older than them). */
  inkFromOlderFields: boolean;
  body: "moved" | "kept" | "empty";
  /** The moved body had been saved after the note was made, still exactly in the upload's form (pdfTextFromUploadBody): a save that
   *  kept the machine's words. Reported on its own so a person can check. The app's fill of an empty body on open wrote the raw
   *  text instead; that body is not recognised and is kept (`body: "kept"`), not reported here. */
  bodyFilledLater: boolean;
  /** Characters of the PDF text that go to `pdf_text`. */
  textChars: number;
};

type PdfNoteDecision = { convert: true; plan: PdfConversionPlan } | { convert: false; reason: PdfConversionSkip };

const isDrawing = (record: unknown): boolean => {
  const type = (record as { type?: unknown } | null)?.type;
  return type === "drawing" || type === "shape";
};

const unbracket = (text: string): string => text.replace(/\[\u200b(?=\[)/g, "[").replace(/\s+$/, "");

type InkReading = { ok: true; units: InkPages | null; fromOlderFields: boolean } | { ok: false; reason: PdfConversionSkip };

/** The strokes of the PDF note as the app shows them, as pages in page units, or why they cannot be taken as they are. */
function readEnvelope(inkRaw: string | undefined, legacyAnnotationsRaw: string | undefined): InkReading {
  if (inkRaw !== undefined && inkRaw.trim() !== "") {
    try { JSON.parse(inkRaw); } catch { return { ok: false, reason: "ink_unreadable" }; }
    const decoded = decodeInk(inkRaw);
    if (decoded.kind === "page") return { ok: false, reason: "ink_not_pdf" };
    if (decoded.kind !== "pdf") return { ok: false, reason: "ink_unreadable" };
  }
  const env = decodePdfInk(inkRaw, legacyAnnotationsRaw);
  if (isInkReadOnly(env)) return { ok: false, reason: "ink_requires_newer" };
  if ((env.annotations ?? []).some((record) => !isDrawing(record))) return { ok: false, reason: "has_highlights" };
  const units = withUnits(env).units;
  const pages = units && Object.keys(units.pages).length > 0 ? units : null;
  return { ok: true, units: pages, fromOlderFields: pages !== null && currentUnits(env) === null };
}

/** The decision for one note: convert (and exactly what to write) or leave it, and why. Pure. */
function planPdfNote(state: PdfNoteState): PdfNoteDecision {
  const skip = (reason: PdfConversionSkip): PdfNoteDecision => ({ convert: false, reason });
  const pdfUrl = state.attributes.pdf_url;
  if (!pdfUrl) throw new Error("planPdfNote: not a PDF note");
  if (pdfUrl.source === "markdown" || pdfUrl.source === "frontmatter") return skip("pdf_url_from_text");
  const pages = pagesFromPdfUrl(pdfUrl.value);
  if (!decodeNotePages(encodeNotePages(pages)).ok) return skip("pdf_url_not_media");
  if (!state.fileExists) return skip("file_missing");
  if (state.handwritingOff) return skip("handwriting_off");
  if (state.attributes.note_pages) return skip("has_note_pages");
  if (state.attributes.note_ink) return skip("has_note_ink");
  if (state.views.some((view) => view.layout === HANDWRITING_LAYOUT)) return skip("has_handwriting_tab");
  if (state.views.some((view) => view.layout === CONTENT_LAYOUT)) return skip("has_content_tab_record");
  const ink = readEnvelope(state.attributes.ink_data?.value, state.attributes.pdf_annotations?.value);
  if (!ink.ok) return skip(ink.reason);

  const hasBody = state.markdown.trim() !== "";
  const uploadForm = pdfTextFromUploadBody(state.markdown);
  const filledLater = state.bodySavedByPerson && uploadForm !== null;
  const body: PdfConversionPlan["body"] = !hasBody ? "empty" : state.inTrash || (state.bodySavedByPerson && !filledLater) ? "kept" : "moved";
  const text = body === "moved" ? uploadForm ?? unbracket(state.markdown) : "";
  const shape = pdfNoteShape({ pages, pdfText: { [WHOLE_RUN_TEXT_KEY]: text }, showContent: body === "kept" });
  // The note's other tabs (a table, a whiteboard…) stay after 「PDF」 and 「內容」: the two go before the first of them.
  const others = state.views.map((view) => Number(view.pin_order) || 0);
  const offset = others.length > 0 ? Math.min(0, Math.min(...others) - shape.tabs.length) : 0;
  const placed: PdfNoteShape = { ...shape, tabs: shape.tabs.map((tab) => ({ ...tab, pin_order: tab.pin_order + offset })) };
  const units = ink.units;
  const strokes = units ? Object.values(units.pages).reduce((n, page) => n + page.doc.strokes.length + (page.doc.shapes?.length ?? 0), 0) : 0;
  return {
    convert: true,
    plan: {
      shape: placed,
      noteInk: units ? encodeInk(noteDoc({ ...units, carrier: true })!) : null,
      inkPages: units ? Object.keys(units.pages).length : 0,
      strokes,
      inkFromOlderFields: ink.fromOlderFields,
      body,
      textChars: text.length,
      bodyFilledLater: body === "moved" && filledLater,
    },
  };
}

// ── Reading ────────────────────────────────────────────────────────────────

type PdfConversionScope = { workspaceId?: string };

/** The notes that still have the older shape: a `pdf_url`, live or in the trash. */
const olderPdfNotes = (scope: PdfConversionScope) => notesWithAttribute(PDF_URL_ATTR, scope.workspaceId);

/** The media file name of a `/api/media/<name>` address, else null. */
const mediaName = (url: string): string | null => url.startsWith(MEDIA_URL_PREFIX) ? url.slice(MEDIA_URL_PREFIX.length) : null;

/** One note's state, read in the caller's transaction; `lock` takes the note's row for the write. Null when the note is gone. */
async function readPdfNote(workspaceId: string, noteId: string, { lock }: { lock: boolean }): Promise<PdfNoteState | null> {
  const note = await noteTextForJob(workspaceId, noteId, { lock });
  if (!note) return null;
  const attributes: PdfNoteState["attributes"] = {};
  for (const row of await storedAttributesForJob(workspaceId, noteId, KEYS)) {
    attributes[row.key as (typeof KEYS)[number]] = { value: row.value, value_type: row.value_type, is_inheritable: row.is_inheritable, source: row.source };
  }
  const name = attributes.pdf_url ? mediaName(attributes.pdf_url.value) : null;
  const off = await db.selectFrom("workspaces").select(sql<boolean>`modules_off ? ${HANDWRITING_LAYOUT}`.as("off")).where("id", "=", workspaceId).executeTakeFirst();
  return {
    workspaceId, noteId,
    inTrash: note.inTrash,
    markdown: note.markdown,
    attributes,
    views: await viewRecordsOf("note", workspaceId, noteId),
    bodySavedByPerson: await bodySavedAfterCreation(workspaceId, noteId),
    fileExists: name !== null && (await mediaFiles().info(name)) !== null,
    handwritingOff: off?.off === true,
  };
}

// ── Writing ────────────────────────────────────────────────────────────────

/** Thrown to leave a note as it is: it rolls the note's transaction back (the stamp it took included) and the reason is what the
 *  report says. Neither a refusal with a status nor an Error: the reason only reaches the script's report, never an HTTP answer or a
 *  log, so it has no words for the person and no stack to keep. */
class LeftAsItIs {
  constructor(readonly reason: PdfConversionSkip | PdfRestoreSkip) {}
}

const hashOrNull = (value: string | null | undefined): string | null => (value == null ? null : sha256Hex(value));
/** A stored source a write may name again (`explicit` is the older spelling of `ui`: spine/attributeSource.ts). */
const writableSource = (source: string): AttributeWriteSource =>
  (["ui", "markdown", "frontmatter", "dispatcher", "derived"] as const).find((s) => s === source) ?? "ui";

async function setAttribute(workspaceId: string, noteId: string, key: string, next: { value: string; value_type?: string; is_inheritable?: boolean; source: AttributeWriteSource } | null, uiContext: string): Promise<void> {
  await recordAttributeChange({
    workspaceId, nodeId: noteId, key, actor: systemActorFor("pdf-page-conversion"),
    next, rule: "always", authority: { kind: "system" }, uiContext,
  });
}

async function addTab(workspaceId: string, noteId: string, tab: PdfNoteShape["tabs"][number]): Promise<string> {
  const viewId = randomUUID();
  await mutate({
    actor: systemActorFor("pdf-page-conversion"), workspaceId, authority: { kind: "system" },
    event: {
      type: "COLLECTION_VIEW_CREATED", targetType: "node", targetId: noteId,
      payload: { node_id: noteId, view_id: viewId, name: tab.name, layout: tab.layout },
      txMeta: { inverse_op: "collection_view.deleted", ui_context: CONVERT_CONTEXT },
    },
    apply: async () => {
      const at = new Date().toISOString();
      await insertView({
        workspaceId, holderId: noteId, viewId, layout: tab.layout,
        element: { name: tab.name, filters: [], sorts: [], group_by: null, visible_fields: [], layout_config: tab.layout_config ?? {}, pin_order: tab.pin_order, created_at: at, updated_at: at },
      });
    },
  });
  return viewId;
}

async function dropTab(workspaceId: string, noteId: string, view: ViewRecord): Promise<void> {
  await mutate({
    actor: systemActorFor("pdf-page-conversion"), workspaceId, authority: { kind: "system" },
    event: {
      type: "COLLECTION_VIEW_DELETED", targetType: "node", targetId: noteId,
      payload: { node_id: noteId, view_id: view.id, name: view.name },
      txMeta: { inverse_op: "collection_view.created", prev_field_values: view, ui_context: RESTORE_CONTEXT },
    },
    apply: () => removeView(workspaceId, noteId, view.id),
  });
}

async function saveBody(workspaceId: string, noteId: string, markdown: string, base: string, uiContext: string): Promise<void> {
  await updateNode(workspaceId, noteId, { markdown }, {
    actor: systemActorFor("pdf-page-conversion"), baseMarkdown: base, keepUpdatedAt: true, onConflict: "refuse",
    event: { uiContext, cascadeLabel: "pdf-page-conversion.cascade", backupPrefix: "NODE_UPDATED" },
  });
}

/** The reason a failed write is reported under. */
function failureReason(error: unknown, where: { workspaceId: string; noteId: string }): PdfConversionSkip {
  if (error instanceof LeftAsItIs) return error.reason as PdfConversionSkip;
  if ((error as { code?: unknown } | null)?.code === "sync_unit_in_conflict") return "unit_in_conflict";
  if (error instanceof BodyConflictError) return "note_changed";
  log.error("pdf-page-conversion", "could not convert a note", { ...where, err: error });
  return "write_failed";
}

/** Convert one note in one transaction (decided again under the note's lock). Throws LeftAsItIs when it is no longer one to convert. */
async function convertPdfNote(workspaceId: string, noteId: string): Promise<PdfConversionPlan> {
  const actor = systemActorFor("pdf-page-conversion");
  return runCascade({ actor, workspaceId, authority: { kind: "system" }, causeEventId: undefined }, async () => {
    const state = await readPdfNote(workspaceId, noteId, { lock: true });
    if (!state?.attributes.pdf_url) throw new LeftAsItIs("note_changed");
    const decision = planPdfNote(state);
    if (!decision.convert) throw new LeftAsItIs(decision.reason);
    const { plan } = decision;
    for (const attribute of plan.shape.attributes) await setAttribute(workspaceId, noteId, attribute.key, { value: attribute.value, value_type: "text", source: "ui" }, CONVERT_CONTEXT);
    if (plan.noteInk !== null) await setAttribute(workspaceId, noteId, NOTE_INK_ATTR, { value: plan.noteInk, value_type: "text", source: "ui" }, CONVERT_CONTEXT);
    // 「PDF」 before 「內容」: the 「內容」 record is hidden only while another tab shows (functionRefs keepContentTabShowing).
    const viewIds: string[] = [];
    for (const tab of plan.shape.tabs) viewIds.push(await addTab(workspaceId, noteId, tab));
    if (state.attributes.ink_data) await setAttribute(workspaceId, noteId, INK_DATA_ATTR, null, CONVERT_CONTEXT);
    await setAttribute(workspaceId, noteId, PDF_URL_ATTR, null, CONVERT_CONTEXT);
    if (plan.body === "moved") await saveBody(workspaceId, noteId, "", state.markdown, CONVERT_CONTEXT);
    const wrote = (key: string) => plan.shape.attributes.find((a) => a.key === key)?.value ?? null;
    await db.insertInto("pdf_page_conversions").values({
      workspace_id: workspaceId, node_id: noteId,
      before_attributes: JSON.stringify({ pdf_url: state.attributes.pdf_url, ink_data: state.attributes.ink_data ?? null }),
      body_before: plan.body === "moved" ? state.markdown : null,
      view_ids: viewIds,
      after_hashes: JSON.stringify({
        note_pages: hashOrNull(wrote(NOTE_PAGES_ATTR)), note_ink: hashOrNull(plan.noteInk), pdf_text: hashOrNull(wrote(PDF_TEXT_ATTR)),
        body: plan.body === "moved" ? sha256Hex("") : null,
      }),
    }).execute();
    return plan;
  });
}

type PdfConversionNote = { workspaceId: string; noteId: string; inTrash: boolean } & (
  | { outcome: "converted" | "would_convert"; inkPages: number; strokes: number; inkFromOlderFields: boolean; body: PdfConversionPlan["body"]; bodyFilledLater: boolean; textChars: number; tabsShown: string[] }
  | { outcome: "left"; reason: PdfConversionSkip });

type PdfConversionReport = {
  dryRun: boolean;
  notes: PdfConversionNote[];
  /** Converted notes that have an `ink_data` again: a device that still had the older note open (or strokes waiting offline) saved
   *  it after the conversion. The new shape does not show it; the strokes are in that value (and its History) to be fetched by hand. */
  inkCameBack: Array<{ workspaceId: string; noteId: string }>;
};

const summary = (plan: PdfConversionPlan) => ({
  inkPages: plan.inkPages, strokes: plan.strokes, inkFromOlderFields: plan.inkFromOlderFields, body: plan.body, bodyFilledLater: plan.bodyFilledLater, textChars: plan.textChars,
  tabsShown: plan.shape.tabs.filter((tab) => !tab.layout_config?.hidden).map((tab) => tab.name),
});

/** Convert every older PDF note in `scope`, one transaction each; with `dryRun`, write nothing and say what each would become.
 *  Idempotent: a converted note no longer has `pdf_url`, so a second run does not see it. */
export async function convertPdfNotes({ dryRun, ...scope }: PdfConversionScope & { dryRun: boolean }): Promise<PdfConversionReport> {
  const notes: PdfConversionNote[] = [];
  for (const where of await olderPdfNotes(scope)) {
    const read = await readPdfNote(where.workspaceId, where.noteId, { lock: false });
    if (!read?.attributes.pdf_url) continue;
    const state = read;
    const at = { ...where, inTrash: state.inTrash };
    const decision = planPdfNote(state);
    if (!decision.convert) { notes.push({ ...at, outcome: "left", reason: decision.reason }); continue; }
    if (dryRun) { notes.push({ ...at, outcome: "would_convert", ...summary(decision.plan) }); continue; }
    try {
      notes.push({ ...at, outcome: "converted", ...summary(await convertPdfNote(where.workspaceId, where.noteId)) });
    } catch (error) {
      notes.push({ ...at, outcome: "left", reason: failureReason(error, where) });
    }
  }
  return { dryRun, notes, inkCameBack: await inkBackAfterConversion(scope) };
}

/** The notes this server converted (and did not put back) that hold an `ink_data` again. */
async function inkBackAfterConversion(scope: PdfConversionScope): Promise<Array<{ workspaceId: string; noteId: string }>> {
  let query = db.selectFrom("pdf_page_conversions").select(["workspace_id", "node_id"]).where("restored_at", "is", null);
  if (scope.workspaceId !== undefined) query = query.where("workspace_id", "=", scope.workspaceId);
  const out: Array<{ workspaceId: string; noteId: string }> = [];
  for (const row of await query.orderBy("id").execute()) {
    if ((await storedAttributesForJob(row.workspace_id, row.node_id, [INK_DATA_ATTR])).length > 0) out.push({ workspaceId: row.workspace_id, noteId: row.node_id });
  }
  return out;
}

// ── Putting a note back ────────────────────────────────────────────────────

type PdfRestoreSkip = "changed_since" | "in_trash" | "unit_in_conflict" | "write_failed";
type PdfRestoreNote = { workspaceId: string; noteId: string } & ({ outcome: "restored" | "would_restore" } | { outcome: "left"; reason: PdfRestoreSkip });

type Conversion = { id: string; workspace_id: string; node_id: string; before_attributes: unknown; body_before: string | null; view_ids: string[]; after_hashes: unknown };
type AfterHashes = { note_pages: string | null; note_ink: string | null; pdf_text: string | null; body: string | null };
type BeforeAttributes = { pdf_url: StoredAttribute; ink_data: StoredAttribute | null };

/** The note still holds exactly what the conversion wrote (nobody drew, wrote or changed its pages since), so putting the older shape back loses nothing. */
function unchangedSince(state: PdfNoteState, conversion: Conversion): boolean {
  const after = conversion.after_hashes as AfterHashes;
  const a = state.attributes;
  return !a.pdf_url && !a.ink_data
    && hashOrNull(a.note_pages?.value) === after.note_pages
    && hashOrNull(a.note_ink?.value) === after.note_ink
    && hashOrNull(a.pdf_text?.value) === after.pdf_text
    && (conversion.body_before === null || sha256Hex(state.markdown) === after.body);
}

async function restorePdfNote(conversion: Conversion): Promise<void> {
  const workspaceId = conversion.workspace_id, noteId = conversion.node_id;
  await runCascade({ actor: systemActorFor("pdf-page-conversion"), workspaceId, authority: { kind: "system" }, causeEventId: undefined }, async () => {
    const state = await readPdfNote(workspaceId, noteId, { lock: true });
    if (!state) throw new LeftAsItIs("changed_since");
    // A body is saved only on a live note: one whose conversion moved its body waits until it is out of the trash.
    if (state.inTrash && conversion.body_before !== null) throw new LeftAsItIs("in_trash");
    if (!unchangedSince(state, conversion)) throw new LeftAsItIs("changed_since");
    const before = conversion.before_attributes as BeforeAttributes;
    const put = (attribute: StoredAttribute) => ({ value: attribute.value, value_type: attribute.value_type, is_inheritable: attribute.is_inheritable, source: writableSource(attribute.source) });
    await setAttribute(workspaceId, noteId, PDF_URL_ATTR, put(before.pdf_url), RESTORE_CONTEXT);
    if (before.ink_data) await setAttribute(workspaceId, noteId, INK_DATA_ATTR, put(before.ink_data), RESTORE_CONTEXT);
    for (const key of [NOTE_PAGES_ATTR, NOTE_INK_ATTR, PDF_TEXT_ATTR] as const) {
      if (state.attributes[key]) await setAttribute(workspaceId, noteId, key, null, RESTORE_CONTEXT);
    }
    // 「內容」 first: removing 「PDF」 while a hidden 「內容」 is left would show it again (keepContentTabShowing), which is then removed anyway.
    const added = state.views.filter((view) => conversion.view_ids.includes(view.id)).sort((x, y) => (x.layout === CONTENT_LAYOUT ? -1 : 0) - (y.layout === CONTENT_LAYOUT ? -1 : 0));
    for (const view of added) await dropTab(workspaceId, noteId, view);
    if (conversion.body_before !== null) await saveBody(workspaceId, noteId, conversion.body_before, state.markdown, RESTORE_CONTEXT);
    await db.updateTable("pdf_page_conversions").set({ restored_at: sql`now()` }).where("id", "=", conversion.id).execute();
  });
}

/** Put the converted notes of `scope` back in the older shape, one transaction each (a new write: the conversion stays in History). A note
 *  changed since its conversion is left as it is and reported. With `dryRun`, write nothing. */
export async function restorePdfNotes({ dryRun, ...scope }: PdfConversionScope & { dryRun: boolean }): Promise<PdfRestoreNote[]> {
  let query = db.selectFrom("pdf_page_conversions")
    .select(["id", "workspace_id", "node_id", "before_attributes", "body_before", "view_ids", "after_hashes"])
    .where("restored_at", "is", null);
  if (scope.workspaceId !== undefined) query = query.where("workspace_id", "=", scope.workspaceId);
  const out: PdfRestoreNote[] = [];
  for (const conversion of await query.orderBy("id").execute() as Conversion[]) {
    const where = { workspaceId: conversion.workspace_id, noteId: conversion.node_id };
    if (dryRun) {
      const state = await readPdfNote(where.workspaceId, where.noteId, { lock: false });
      out.push(!state || !unchangedSince(state, conversion) ? { ...where, outcome: "left", reason: "changed_since" }
        : state.inTrash && conversion.body_before !== null ? { ...where, outcome: "left", reason: "in_trash" } : { ...where, outcome: "would_restore" });
      continue;
    }
    try {
      await restorePdfNote(conversion);
      out.push({ ...where, outcome: "restored" });
    } catch (error) {
      const reason: PdfRestoreSkip = error instanceof LeftAsItIs ? error.reason as PdfRestoreSkip
        : (error as { code?: unknown } | null)?.code === "sync_unit_in_conflict" ? "unit_in_conflict" : "write_failed";
      if (reason === "write_failed") log.error("pdf-page-conversion", "could not restore a note", { ...where, err: error });
      out.push({ ...where, outcome: "left", reason });
    }
  }
  return out;
}
