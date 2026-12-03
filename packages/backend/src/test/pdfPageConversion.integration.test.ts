// The PDF page conversion (services/pdfPageConversion.ts; proposal pdf-pages-in-note-2026-11-16.md §4, step 5): the PDF notes made before
// `note_pages` are written as the older app wrote them (through the routes, as the person: `pdf_url`, the PDF's text in a code fence as the
// body, the strokes in the `ink_data` envelope), converted, and checked against what a new PDF note is (pdfNoteShape), the strokes record by
// record, the History, a second run, a run stopped half way, and the way back.
// realPostgresAlso: one transaction per note with a row lock and a trigger-refused write; the all-or-nothing case needs real rollbacks.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeInk, legacyFingerprint, notePages, pdfPageRecord, inkPageOrder, type InkDocument, type InkPages } from "@onden/markdown/ink";
import { decodeNotePages, pagesFromPdfUrl, pdfNoteShape, pdfTextAsBody } from "@onden/markdown/note-pages";
/** The name a PDF note's 「手寫」 tab is made with (pdfNoteShape). */
const PDF_TAB_NAME = "PDF";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { convertPdfNotes, restorePdfNotes } from "../services/pdfPageConversion.js";
import { pdfTextOf } from "../services/pdfText.js";
import { searchNodes } from "../services/nodeSearch.js";
import { viewRecordsOf } from "../services/functionRefs.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
let actor: ActorCtx = { id: "pdf-conversion-owner", name: "Owner", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const files: string[] = [];
/** A PDF in the media store; `missing` names one that is not there. */
function pdfFile({ missing = false } = {}): string {
  const name = `${randomBytes(16).toString("hex")}.pdf`;
  if (!missing) {
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, name), "%PDF-1.4 test");
    files.push(name);
  }
  return `/api/media/${name}`;
}

/** The body the older upload wrote: the PDF's text in a code fence, `[[` broken by a zero-width space. */
/** An older PDF note's body as the upload wrote it (the one format: @onden/markdown/note-pages). */
const uploadBody = pdfTextAsBody;

const page = (strokes: Array<[number, number][]>): InkDocument => ({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: strokes.map((points, i) => ({ id: `s${i}-${randomUUID().slice(0, 6)}`, points, color: "#d33", size: 3, toolId: "pen" })),
});
/** An envelope as the app writes it since page units: `units` current against the older fields. */
function envelope(units: InkPages, annotations: unknown[] = []): string {
  const older = { pages: {}, annotations: annotations as Array<{ id: string; type?: unknown }> };
  return JSON.stringify({ version: 1, ...older, units, unitsFrom: legacyFingerprint(older) });
}
const twoPages = (): InkPages => ({
  version: 1,
  pages: {
    "pdf:1": pdfPageRecord(1, page([[[100, 120], [300, 340]], [[500.5, 600.25], [700, 900]]]), Math.SQRT2),
    "pdf:3": pdfPageRecord(3, page([[[10, 10], [990, 1400]]]), 1.25),
  },
});

/** A PDF note made by the older upload, as the person. */
async function olderPdfNote(opts: { url?: string; text?: string; ink?: string; extra?: Array<{ key: string; value: string }> } = {}): Promise<{ id: string; url: string }> {
  const url = opts.url ?? pdfFile();
  const res = await send("/nodes", "POST", {
    title: `Lecture ${randomUUID().slice(0, 6)}`, markdown: uploadBody(opts.text ?? "Photosynthesis happens in the chloroplast. See [[1]]."),
    attributes: [{ key: "pdf_url", value: url }, ...(opts.extra ?? [])],
  });
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  if (opts.ink !== undefined) expect((await send(`/nodes/${id}/attributes/ink_data`, "PUT", { value: opts.ink })).status).toBe(200);
  return { id, url };
}

const attrs = async (id: string) => Object.fromEntries((await q<{ key: string; value: string; value_type: string; is_inheritable: boolean }>(
  `SELECT key, value, value_type, is_inheritable FROM node_attributes WHERE node_id = $1 ORDER BY key`, [id])).rows.map((r) => [r.key, r]));
const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
const tabsOf = async (id: string) => (await viewRecordsOf("note", workspaceId, id))
  .sort((a, b) => Number(a.pin_order) - Number(b.pin_order))
  .map((v) => ({ layout: v.layout, name: v.name, hidden: (v.layout_config as { hidden?: boolean } | undefined)?.hidden === true, pin_order: Number(v.pin_order) }));
/** Everything a note is, for "put back exactly as it was". */
const snapshot = async (id: string) => ({ attrs: await attrs(id), body: await bodyOf(id), tabs: await tabsOf(id) });
const noteOf = (report: Awaited<ReturnType<typeof convertPdfNotes>>, id: string) => report.notes.find((n) => n.noteId === id);
const reasonOf = (report: Awaited<ReturnType<typeof convertPdfNotes>>, id: string) => {
  const n = noteOf(report, id);
  return n?.outcome === "left" ? n.reason : n?.outcome;
};

describe.skipIf(!isTestDb)("converting the older PDF notes to pages (DB)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('PdfConversion',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });
  afterAll(() => { for (const name of files) rmSync(join(MEDIA_DIR, name), { force: true }); });

  it("a note with strokes: the same pages under the same keys, the text in pdf_text, 「PDF」 first and 「內容」 hidden: what pdfNoteShape says a PDF note is", async () => {
    const units = twoPages();
    const { id, url } = await olderPdfNote({ ink: envelope(units) });
    const before = await snapshot(id);

    const dry = await convertPdfNotes({ dryRun: true, workspaceId });
    expect(noteOf(dry, id)).toMatchObject({ outcome: "would_convert", inkPages: 2, strokes: 3, body: "moved", tabsShown: [PDF_TAB_NAME] });
    expect(await snapshot(id)).toEqual(before); // the dry run wrote nothing

    const report = await convertPdfNotes({ dryRun: false, workspaceId });
    expect(noteOf(report, id)).toMatchObject({ outcome: "converted", inkPages: 2, strokes: 3, body: "moved" });

    const after = await attrs(id);
    expect(after.pdf_url).toBeUndefined();
    expect(after.ink_data).toBeUndefined();
    // The one definition: the shape a PDF note has, from the same function the upload uses.
    const text = "Photosynthesis happens in the chloroplast. See [[1]].";
    const expected = pdfNoteShape({ pages: pagesFromPdfUrl(url), pdfText: { pdf: text }, showContent: false });
    for (const a of expected.attributes) expect(after[a.key]?.value, a.key).toBe(a.value);
    expect(await tabsOf(id)).toEqual(expected.tabs.map((t) => ({ layout: t.layout, name: t.name, hidden: t.layout_config?.hidden === true, pin_order: t.pin_order })));
    expect(await bodyOf(id)).toBe("");
    // A new upload's list differs only by its run's minted id: the same file, every page, one run.
    const listed = decodeNotePages(after.note_pages!.value);
    expect(listed.ok && listed.pages.runs).toEqual([{ id: "pdf", kind: "pdf", file: url, from: 1, to: null }]);

    // Strokes: every page record, point for point, under the key it had (a 「手寫」 tab reads note_ink as notePages).
    const stored = decodeInk(after.note_ink!.value);
    expect(stored.kind).toBe("page");
    const pages = notePages(stored.kind === "page" ? stored.doc : null);
    expect(inkPageOrder(pages)).toEqual(["pdf:1", "pdf:3"]); // the empty carrier page is not a page
    for (const key of ["pdf:1", "pdf:3"]) expect(pages.pages[key], key).toEqual(units.pages[key]);

    // The AI and the semantic index read the text (services/pdfText.ts).
    expect(await pdfTextOf(workspaceId, id)).toBe(text);
    // Text search finds it by that text (the body is empty now), with the sentence that matched.
    const hit = (await searchNodes(workspaceId, "chloroplast", actor)).find((r) => r.id === id);
    expect(hit?.snippet?.text).toContain("happens in the chloroplast");

    // History: system writes, never the person's.
    const events = (await q<{ event_type: string; actor_type: string; actor_id: string }>(
      `SELECT event_type, actor_type, actor_id FROM domain_events WHERE target_id = $1 AND actor_id = 'system-pdf-page-conversion' ORDER BY id`, [id])).rows;
    expect(events.map((e) => e.event_type).sort()).toEqual(
      ["ATTRIBUTE_DELETED", "ATTRIBUTE_DELETED", "ATTRIBUTE_SET", "ATTRIBUTE_SET", "ATTRIBUTE_SET", "COLLECTION_VIEW_CREATED", "COLLECTION_VIEW_CREATED", "NODE_UPDATED"]);
    expect(new Set(events.map((e) => e.actor_type))).toEqual(new Set(["system"]));
  });

  it("negative control: the stroke comparison above notices a point that moved", async () => {
    const units = twoPages();
    const moved: InkPages = structuredClone(units);
    moved.pages["pdf:1"]!.doc.strokes[0]!.points[0] = [101, 120];
    expect(moved.pages["pdf:1"]).not.toEqual(units.pages["pdf:1"]);
  });

  it("without strokes; a person's own text stays and 「內容」 stays shown, second; a highlight and broken ink are left", async () => {
    const plain = await olderPdfNote();
    const written = await olderPdfNote();
    expect((await send(`/nodes/${written.id}`, "PATCH", { markdown: "我自己的筆記" })).status).toBe(200);
    const highlight = await olderPdfNote({
      ink: envelope({ version: 1, pages: {} }, [{ id: "h1", type: "text", content: { text: "chloroplast" }, position: { boundingRect: { x1: 1, y1: 2, x2: 3, y2: 4, width: 600, height: 800, pageNumber: 1 }, rects: [], pageNumber: 1 } }]),
    });
    const broken = await olderPdfNote({ ink: "{not json" });
    const beforeLeft = await Promise.all([highlight.id, broken.id].map(snapshot));

    const report = await convertPdfNotes({ dryRun: false, workspaceId });
    expect(noteOf(report, plain.id)).toMatchObject({ outcome: "converted", strokes: 0, body: "moved" });
    expect((await attrs(plain.id)).note_ink).toBeUndefined(); // no strokes, no record
    expect(noteOf(report, written.id)).toMatchObject({ outcome: "converted", body: "kept", tabsShown: [PDF_TAB_NAME, "Content"] });
    expect(await bodyOf(written.id)).toBe("我自己的筆記");
    expect((await attrs(written.id)).pdf_text).toBeUndefined();
    expect((await tabsOf(written.id)).map((t) => [t.name, t.hidden])).toEqual([[PDF_TAB_NAME, false], ["Content", false]]);
    expect(reasonOf(report, highlight.id)).toBe("has_highlights");
    expect(reasonOf(report, broken.id)).toBe("ink_unreadable");
    expect(await Promise.all([highlight.id, broken.id].map(snapshot))).toEqual(beforeLeft);
  });

  it("strokes an app from before page units saved (no `units`, a drawing record in the capture viewport) land where the app draws them", async () => {
    // The record was captured on a page shown 500 × 700 px, in a box from (100, 200) to (300, 400); its points are local to a 200 × 200 frame.
    // Page units are 1000 / 500 = 2 per px, so the point (50, 50) is ((100 + 50) × 2, (200 + 50) × 2) = (300, 500).
    const record = {
      id: "d1", type: "drawing",
      position: { boundingRect: { x1: 100, y1: 200, x2: 300, y2: 400, width: 500, height: 700, pageNumber: 2 }, rects: [] },
      content: { frame: { w: 200, h: 200 }, strokes: [{ points: [{ x: 50, y: 50 }, { x: 150, y: 100, p: 0.5 }], color: "#123456", width: 4, toolId: "pen" }] },
    };
    const older = await olderPdfNote({ ink: JSON.stringify({ version: 1, pages: {}, annotations: [record] }) });
    // An envelope without records of its own takes those of the older `pdf_annotations` attribute (as the app reads it).
    const folded = await olderPdfNote({ ink: JSON.stringify({ version: 1, pages: {} }), extra: [{ key: "pdf_annotations", value: JSON.stringify([record]) }] });
    const child = await send("/nodes", "POST", { title: "a card under it", markdown: "", parent_id: older.id });
    expect(child.status).toBe(201);
    const childId = ((await child.json()) as { id: string }).id;

    const report = await convertPdfNotes({ dryRun: false, workspaceId });
    for (const id of [older.id, folded.id]) {
      expect(noteOf(report, id), id).toMatchObject({ outcome: "converted", strokes: 1, inkPages: 1, inkFromOlderFields: true });
      const stored = decodeInk((await attrs(id)).note_ink!.value);
      const pages = notePages(stored.kind === "page" ? stored.doc : null);
      expect(inkPageOrder(pages)).toEqual(["pdf:2"]);
      const stroke = pages.pages["pdf:2"]!.doc.strokes[0]!;
      expect(stroke.id).toBe("d1");
      expect(stroke.points).toEqual([[300, 500], [500, 600, 0.5]]);
      expect(stroke.size).toBe(8);
      expect(pages.pages["pdf:2"]!.size).toEqual({ width: 1000, height: 1400 }); // the capture viewport's 700 / 500
    }
    // The older attribute is left as it was (nothing reads it once the note is converted).
    expect((await attrs(folded.id)).pdf_annotations?.value).toBe(JSON.stringify([record]));
    // A note under a PDF note stays under it.
    expect((await q<{ parent_id: string }>(`SELECT parent_id::text FROM content_nodes WHERE id = $1`, [childId])).rows[0]!.parent_id).toBe(older.id);
  });

  it("two notes sharing a file both convert and the file stays; the trash converts; a missing file and a note that has a 「手寫」 tab are left", async () => {
    const shared = pdfFile();
    const a = await olderPdfNote({ url: shared });
    const b = await olderPdfNote({ url: shared });
    const missing = await olderPdfNote({ url: pdfFile({ missing: true }) });
    const trashed = await olderPdfNote({ ink: envelope(twoPages()) });
    expect((await send(`/nodes/${trashed.id}`, "DELETE")).status).toBe(200);
    const withTab = await olderPdfNote();
    expect((await send(`/nodes/${withTab.id}/views`, "POST", { name: "手寫", layout: "handwriting", visible_fields: [] })).status).toBe(201);

    const report = await convertPdfNotes({ dryRun: false, workspaceId });
    expect([reasonOf(report, a.id), reasonOf(report, b.id)]).toEqual(["converted", "converted"]);
    const listed = await Promise.all([a.id, b.id].map(async (id) => decodeNotePages((await attrs(id)).note_pages!.value)));
    expect(listed.map((p) => p.ok && p.pages.runs[0]!.kind === "pdf" && p.pages.runs[0]!.file)).toEqual([shared, shared]);
    // The media store keeps a file any attribute value names (services/mediaOwners.ts mediaReferences): note_pages names it.
    const naming = await q(`SELECT 1 FROM node_attributes WHERE workspace_id = $1 AND strpos(value, $2) > 0`, [workspaceId, shared.slice("/api/media/".length)]);
    expect(naming.rows.length).toBe(2);
    expect(reasonOf(report, missing.id)).toBe("file_missing");
    // In the trash it is converted too (it can be put back); its body is saved only on a live note, so the text stays and 「內容」 shows.
    expect(noteOf(report, trashed.id)).toMatchObject({ outcome: "converted", inTrash: true, strokes: 3, body: "kept", tabsShown: [PDF_TAB_NAME, "Content"] });
    expect(await bodyOf(trashed.id)).toBe(uploadBody("Photosynthesis happens in the chloroplast. See [[1]]."));
    expect((await attrs(trashed.id)).pdf_url).toBeUndefined();
    expect(reasonOf(report, withTab.id)).toBe("has_handwriting_tab");

    // A workspace with the handwriting module off would not show the 「PDF」 tab: its notes are left.
    const off = await olderPdfNote();
    await q(`UPDATE workspaces SET modules_off = modules_off || '["handwriting"]'::jsonb WHERE id = $1`, [workspaceId]);
    try {
      expect(reasonOf(await convertPdfNotes({ dryRun: true, workspaceId }), off.id)).toBe("handwriting_off");
    } finally {
      await q(`UPDATE workspaces SET modules_off = modules_off - 'handwriting' WHERE id = $1`, [workspaceId]);
    }
    expect(reasonOf(await convertPdfNotes({ dryRun: false, workspaceId }), off.id)).toBe("converted");
  });

  it("a second run converts nothing; a run stopped inside a note leaves that note as it was, and the next run converts it", async () => {
    await convertPdfNotes({ dryRun: false, workspaceId }); // whatever the tests before this one left (their order is shuffled)
    expect((await convertPdfNotes({ dryRun: false, workspaceId })).notes.filter((n) => n.outcome === "converted")).toEqual([]);

    const units = twoPages();
    const stopped = await olderPdfNote({ ink: envelope(units) });
    const before = await snapshot(stopped.id);
    // The last write of the note's transaction fails (the ledger row): everything before it in that note goes back.
    await q(`CREATE OR REPLACE FUNCTION pdf_conversion_test_stop() RETURNS trigger AS $$ BEGIN
               IF NEW.node_id = '${stopped.id}'::uuid THEN RAISE EXCEPTION 'stopped'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER pdf_conversion_test_stop BEFORE INSERT ON pdf_page_conversions FOR EACH ROW EXECUTE FUNCTION pdf_conversion_test_stop()`);
    try {
      const report = await convertPdfNotes({ dryRun: false, workspaceId });
      expect(reasonOf(report, stopped.id)).toBe("write_failed");
    } finally {
      await q(`DROP TRIGGER pdf_conversion_test_stop ON pdf_page_conversions`);
      await q(`DROP FUNCTION pdf_conversion_test_stop()`);
    }
    expect(await snapshot(stopped.id)).toEqual(before);

    const again = await convertPdfNotes({ dryRun: false, workspaceId });
    expect(noteOf(again, stopped.id)).toMatchObject({ outcome: "converted", strokes: 3 });
    expect((await convertPdfNotes({ dryRun: false, workspaceId })).notes.find((n) => n.noteId === stopped.id)).toBeUndefined();
  });

  it("a body saved again in the upload's form is moved and reported as such; the app's raw-text fill and a real edit stay", async () => {
    // A save after the creation that kept the upload's words in its form (an editor round trip).
    const resaved = await olderPdfNote({ text: "" });
    expect(await bodyOf(resaved.id)).toBe("");
    expect((await send(`/nodes/${resaved.id}`, "PATCH", { markdown: uploadBody("Mitochondria [[2]]") })).status).toBe(200);
    // What the app's fill on open (2026-11-16) really wrote: the raw text, saved in the name of whoever opened the note. Not
    // recognised as the upload's: kept as the person's text, with 「內容」 shown.
    const filled = await olderPdfNote({ text: "" });
    expect((await send(`/nodes/${filled.id}`, "PATCH", { markdown: "Mitochondria [[2]]" })).status).toBe(200);
    // Negative control: a save of the person's own words is theirs.
    const edited = await olderPdfNote({ text: "" });
    expect((await send(`/nodes/${edited.id}`, "PATCH", { markdown: "我的摘要" })).status).toBe(200);
    // Negative control: one code fence is not enough; a person's own fence (a language, or a bare `[[` the upload would break) is theirs.
    const fenced = await olderPdfNote({ text: "" });
    expect((await send(`/nodes/${fenced.id}`, "PATCH", { markdown: "```js\nconst x = 1;\n```\n" })).status).toBe(200);

    const report = await convertPdfNotes({ dryRun: false, workspaceId });
    expect(noteOf(report, resaved.id)).toMatchObject({ outcome: "converted", body: "moved", bodyFilledLater: true, tabsShown: [PDF_TAB_NAME] });
    expect(await bodyOf(resaved.id)).toBe("");
    expect(await pdfTextOf(workspaceId, resaved.id)).toBe("Mitochondria [[2]]");
    expect(noteOf(report, filled.id)).toMatchObject({ outcome: "converted", body: "kept", bodyFilledLater: false });
    expect(await bodyOf(filled.id)).toBe("Mitochondria [[2]]");
    expect(noteOf(report, edited.id)).toMatchObject({ outcome: "converted", body: "kept", bodyFilledLater: false });
    expect(await bodyOf(edited.id)).toBe("我的摘要");
    expect(noteOf(report, fenced.id)).toMatchObject({ outcome: "converted", body: "kept", bodyFilledLater: false });
    expect(await bodyOf(fenced.id)).toBe("```js\nconst x = 1;\n```\n");
  });

  it("strokes an older device saves into `ink_data` after the conversion are listed, not lost", async () => {
    const note = await olderPdfNote({ ink: envelope(twoPages()) });
    await convertPdfNotes({ dryRun: false, workspaceId });
    expect((await convertPdfNotes({ dryRun: true, workspaceId })).inkCameBack.some((n) => n.noteId === note.id)).toBe(false);
    // A tab that still had the older note open saves its envelope.
    const late = envelope(twoPages());
    expect((await send(`/nodes/${note.id}/attributes/ink_data`, "PUT", { value: late })).status).toBe(200);
    const report = await convertPdfNotes({ dryRun: true, workspaceId });
    expect(report.inkCameBack).toContainEqual({ workspaceId, noteId: note.id });
    expect((await attrs(note.id)).ink_data?.value).toBe(late);
  });

  it("the way back: a converted note is put back exactly; one drawn on since is refused and keeps the new strokes", async () => {
    const units = twoPages();
    const back = await olderPdfNote({ ink: envelope(units) });
    const drawn = await olderPdfNote({ ink: envelope(units) });
    const binned = await olderPdfNote({ ink: envelope(units) });
    expect((await send(`/nodes/${binned.id}`, "DELETE")).status).toBe(200);
    const before = await snapshot(back.id);
    const binnedBefore = await snapshot(binned.id);
    await convertPdfNotes({ dryRun: false, workspaceId });
    expect(await snapshot(back.id)).not.toEqual(before);

    // The person draws on the converted note: putting it back would lose that.
    const ink = (await attrs(drawn.id)).note_ink!.value;
    const more = JSON.parse(ink) as { morePages: { pages: Record<string, { doc: InkDocument }> } };
    more.morePages.pages["pdf:1"]!.doc.strokes.push(page([[[5, 5], [6, 6]]]).strokes[0]!);
    expect((await send(`/nodes/${drawn.id}/attributes/note_ink`, "PUT", { value: JSON.stringify(more) })).status).toBe(200);

    const dry = await restorePdfNotes({ dryRun: true, workspaceId });
    expect(dry.find((n) => n.noteId === back.id)?.outcome).toBe("would_restore");
    const restored = await restorePdfNotes({ dryRun: false, workspaceId });
    expect(restored.find((n) => n.noteId === back.id)?.outcome).toBe("restored");
    expect(restored.find((n) => n.noteId === drawn.id)).toMatchObject({ outcome: "left", reason: "changed_since" });
    expect(await snapshot(back.id)).toEqual(before);
    expect(restored.find((n) => n.noteId === binned.id)?.outcome).toBe("restored"); // its body was not moved, so the trash is no obstacle
    expect(await snapshot(binned.id)).toEqual(binnedBefore);
    expect((await attrs(drawn.id)).note_ink!.value).toBe(JSON.stringify(more));

    // Put back, it is an older PDF note again: the next run converts it again (its shape decides, not the ledger).
    expect(noteOf(await convertPdfNotes({ dryRun: true, workspaceId }), back.id)?.outcome).toBe("would_convert");
  });
});
