// After the PDF page conversion (services/pdfPageConversion.ts; proposal pdf-pages-in-note-2026-11-16.md §4.3–4.4), what the history and the
// restore drill do with a converted note:
//   - 「回到這張」 (restoreInkVersion) of a drawing saved before the conversion writes its strokes into `note_ink`, never `ink_data`;
//   - undoing the conversion's removal of `pdf_url` (or of the `ink_data` envelope) is refused with pdf_became_pages, nothing written;
//   - the restore drill's ink total (drillInvariants `ink_strokes`) is the same before and after a conversion, and a lost stroke fails it.
// Each has its negative control: the same action on a note that was not converted does what it did before.
// realPostgresAlso: on a real server the drill reads a database of its own through a connection of its own, as the drill does.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
  decodeInk, encodeInk, inkPageOrder, legacyFingerprint, noteDoc, notePages, pdfPageRecord, withPageAppended, withPageDoc,
  type InkDocument, type InkPages,
} from "@onden/markdown/ink";
import { dbDriver, pglite, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { restoreEvent } from "../services/eventRestore/index.js";
import { convertPdfNotes } from "../services/pdfPageConversion.js";
import { viewRecordsOf } from "../services/functionRefs.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import type { ActorCtx } from "../types.js";
import { compare, snapshotOf, type Queryable } from "../../scripts/drillInvariants.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { urlOfDatabase } from "./helpers/distSim/nodeDatabaseNames.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
const person: ActorCtx = { id: "pdf-restore-owner", name: "Owner", role: "admin", type: "human" };
let actor: ActorCtx = person;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const files: string[] = [];
function pdfFile(): string {
  const name = `${randomBytes(16).toString("hex")}.pdf`;
  mkdirSync(MEDIA_DIR, { recursive: true });
  writeFileSync(join(MEDIA_DIR, name), "%PDF-1.4 test");
  files.push(name);
  return `/api/media/${name}`;
}

const page = (strokes: Array<[number, number][]>, tag: string): InkDocument => ({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: strokes.map((points, i) => ({ id: `${tag}${i}`, points, color: "#d33", size: 3, toolId: "pen" })),
});
/** An envelope as the app writes it since page units: `units` current against the older fields. */
function envelope(units: InkPages, annotations: unknown[] = []): string {
  const older = { pages: {}, annotations: annotations as Array<{ id: string; type?: unknown }> };
  return JSON.stringify({ version: 1, ...older, units, unitsFrom: legacyFingerprint(older) });
}
/** The first save: three strokes on pages 1 and 3. */
const firstSave = (): InkPages => ({
  version: 1,
  pages: {
    "pdf:1": pdfPageRecord(1, page([[[100, 120], [300, 340]], [[500.5, 600.25], [700, 900]]], "a"), Math.SQRT2),
    "pdf:3": pdfPageRecord(3, page([[[10, 10], [990, 1400]]], "b"), 1.25),
  },
});
/** The second save: a stroke more on page 1, and one on page 2. */
const secondSave = (): InkPages => {
  const pages = firstSave();
  const one = pages.pages["pdf:1"]!.doc;
  return {
    version: 1,
    pages: {
      ...pages.pages,
      "pdf:1": { ...pages.pages["pdf:1"]!, doc: { ...one, strokes: [...one.strokes, ...page([[[40, 40], [60, 80]]], "c").strokes] } },
      "pdf:2": pdfPageRecord(2, page([[[200, 200], [210, 260]]], "d"), Math.SQRT2),
    },
  };
};

/** A PDF note made by the older upload (pdf_url, the text as the body), its drawing saved once per value of `saves`, as the person. */
async function olderPdfNote(saves: string[]): Promise<string> {
  const res = await send("/nodes", "POST", { title: `Lecture ${randomUUID().slice(0, 6)}`, markdown: "```\nPDF text\n```\n", attributes: [{ key: "pdf_url", value: pdfFile() }] });
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  for (const value of saves) expect((await send(`/nodes/${id}/attributes/ink_data`, "PUT", { value })).status).toBe(200);
  return id;
}

const attrs = async (id: string) => Object.fromEntries((await q<{ key: string; value: string }>(
  `SELECT key, value FROM node_attributes WHERE node_id = $1 ORDER BY key`, [id])).rows.map((r) => [r.key, r.value]));
/** The events of `id` that wrote `key`, oldest first. */
const eventsOf = async (id: string, key: string, type = "ATTRIBUTE_SET") => (await q<{ id: string }>(
  `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = $2 AND payload->>'key' = $3 ORDER BY domain_events.id`, [id, type, key])).rows.map((r) => r.id);
const pagesOf = (noteInk: string | undefined): InkPages => {
  const decoded = decodeInk(noteInk);
  expect(decoded.kind).toBe("page");
  return notePages(decoded.kind === "page" ? decoded.doc : null);
};
const restoreDrawing = (id: string, eventId: string) => app.request(`/nodes/${id}/ink-versions/${eventId}/restore?kind=handwriting`, { method: "POST" });
async function convert(id: string): Promise<void> {
  const report = await convertPdfNotes({ dryRun: false, workspaceId });
  expect(report.notes.find((n) => n.noteId === id)?.outcome).toBe("converted");
}

describe.skipIf(!isTestDb)("a converted PDF note: going back to a drawing from before, undoing the conversion (DB)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('PdfRestore',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, person);
  });
  afterAll(() => { for (const name of files) rmSync(join(MEDIA_DIR, name), { force: true }); });

  it("「回到這張」 of a save from before the conversion puts its strokes into note_ink, as they were, and never writes ink_data or pdf_url", async () => {
    const id = await olderPdfNote([envelope(firstSave()), envelope(secondSave())]);
    const [firstEvent] = await eventsOf(id, "ink_data");
    await convert(id);
    // a page the person added to the notebook after the conversion, with a stroke of its own
    const converted = (await attrs(id)).note_ink!;
    const notebook = pagesOf(converted);
    delete notebook.pages.page; // the carrier: not a page (noteDoc stores it again)
    const added = withPageDoc(withPageAppended(notebook, "p1"), "p1", page([[[5, 5], [50, 50]]], "e"));
    const withAdded = encodeInk(noteDoc(added)!);
    expect((await send(`/nodes/${id}/attributes/note_ink`, "PUT", { value: withAdded, base_value: converted })).status).toBe(200);
    const tabsBefore = await viewRecordsOf("note", workspaceId, id);

    const res = await restoreDrawing(id, firstEvent!);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { key: string }).key).toBe("note_ink");

    const after = await attrs(id);
    expect(after.ink_data).toBeUndefined(); // the 「內容」 tab stays a text tab
    expect(after.pdf_url).toBeUndefined();
    const pages = pagesOf(after.note_ink);
    // the PDF pages are the first save's, record for record (page 2, drawn only in the second save, has no strokes)
    const first = firstSave();
    for (const key of ["pdf:1", "pdf:3"]) expect(pages.pages[key], key).toEqual(first.pages[key]);
    expect(pages.pages["pdf:2"]).toBeUndefined();
    // the page added after the conversion is kept, stroke and all
    expect(pages.pages.p1?.doc.strokes.map((s) => s.id)).toEqual(["e0"]);
    expect(inkPageOrder(pages)).toEqual(["pdf:1", "pdf:3", "p1"]);
    expect(await viewRecordsOf("note", workspaceId, id)).toEqual(tabsBefore);
    // an ordinary new save of note_ink: in History and undoable like any other
    expect((await eventsOf(id, "note_ink")).length).toBe(3);
  });

  it("negative control: on a PDF note that was not converted, 「回到這張」 still writes ink_data, and note_ink is not made", async () => {
    const id = await olderPdfNote([envelope(firstSave()), envelope(secondSave())]);
    const [firstEvent] = await eventsOf(id, "ink_data");
    const res = await restoreDrawing(id, firstEvent!);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { key: string }).key).toBe("ink_data");
    const after = await attrs(id);
    expect(after.ink_data).toBe(envelope(firstSave()));
    expect(after.note_ink).toBeUndefined();
  });

  it("a save from before with a text highlight cannot go into the pages whole: refused with pdf_became_pages, nothing written", async () => {
    const highlight = { id: "h1", type: "text", content: { text: "chloroplast" }, position: { boundingRect: { x1: 1, y1: 1, x2: 2, y2: 2, width: 800, height: 1000, pageNumber: 1 } } };
    const id = await olderPdfNote([envelope(firstSave(), [highlight]), envelope(secondSave())]);
    const [firstEvent] = await eventsOf(id, "ink_data");
    await convert(id);
    const before = await attrs(id);
    const res = await restoreDrawing(id, firstEvent!);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("pdf_became_pages");
    expect(await attrs(id)).toEqual(before);
  });

  it("undoing the conversion's removal of pdf_url or of the ink_data envelope is refused with pdf_became_pages, and nothing comes back", async () => {
    const id = await olderPdfNote([envelope(firstSave())]);
    await convert(id);
    const before = await attrs(id);
    for (const key of ["pdf_url", "ink_data"]) {
      const [removal] = await eventsOf(id, key, "ATTRIBUTE_DELETED");
      expect(removal, key).toBeDefined();
      expect(await restoreEvent(removal!, { actor, workspaceId, cascade: false }), key).toMatchObject({ code: "pdf_became_pages", status: 409 });
    }
    expect(await attrs(id)).toEqual(before);
  });

  it("undoing a drawing save from before the conversion would put an envelope back into ink_data: refused the same way", async () => {
    const id = await olderPdfNote([envelope(firstSave()), envelope(secondSave())]);
    await convert(id);
    const before = await attrs(id);
    const [first, second] = await eventsOf(id, "ink_data");
    expect(await restoreEvent(second!, { actor, workspaceId, cascade: false })).toMatchObject({ code: "pdf_became_pages" });
    // the first save's undo would remove a drawing the note no longer has in ink_data: nothing to do, as for any such undo
    expect(await restoreEvent(first!, { actor, workspaceId, cascade: false })).toMatchObject({ code: "already_in_state" });
    expect(await attrs(id)).toEqual(before);
  });

  it("negative control: undoing a drawing save on a PDF note that was not converted still puts the earlier envelope back", async () => {
    const id = await olderPdfNote([envelope(firstSave()), envelope(secondSave())]);
    const [, second] = await eventsOf(id, "ink_data");
    expect(await restoreEvent(second!, { actor, workspaceId, cascade: false })).toMatchObject({ restored: true });
    expect((await attrs(id)).ink_data).toBe(envelope(firstSave()));
  });
});

// ── The restore drill across a conversion ────────────────────────────────────
// The drill's counts are of a whole database: the notes are made and converted on a node of their own (helpers/distSim/realNode.ts: a
// database of the real server, or a PGlite), read by snapshotOf through a connection of its own, as the drill reads its restored copy.
describe.skipIf(!isTestDb)("the restore drill across a PDF page conversion (DB)", () => {
  let node: RealNode | null = null;
  /** Run `fn` on the node's database through a connection that is not the backend's pool. */
  async function ownConnection<T>(fn: (c: Queryable) => Promise<T>): Promise<T> {
    if (node!.pg) return fn(node!.pg);
    const c = new pg.Client({ connectionString: urlOfDatabase(node!.database!) });
    await c.connect();
    try { return await fn(c); } finally { await c.end(); }
  }
  const snapshot = () => ownConnection(snapshotOf);
  /** A change the app would never make (what a broken conversion or migration would leave), written past its write rules. */
  const damage = (sql: string, params: unknown[]) => ownConnection((c) => c.query(sql, params));
  afterAll(async () => { await node?.close(); });

  it("the ink total is the same before and after; a stroke the conversion lost, or another note's body changed, fails the drill", async () => {
    node = await RealNode.open("drill");
    const ownWorkspace = workspaceId;
    const ownActor = actor;
    // On PGlite onNode points the process's one handle at the node and leaves it there (realNode.ts): this file's other tests use the
    // process's own database, so the handle is pointed back when this one is done. (A real server: onNode(null) points the pool back.)
    const holder = dbDriver === "pglite" ? pglite as unknown as { opened: unknown } : null;
    const ownPglite = holder?.opened;
    try {
      await onNode(node, async () => {
        workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('PdfDrill',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
        actor = await persistActor(workspaceId, person);
        const pdf = await olderPdfNote([envelope(firstSave()), envelope(secondSave())]);
        await olderPdfNote([envelope(firstSave())]);
        // a handwriting page and a note with no drawing: the conversion leaves them alone
        const plain = await send("/nodes", "POST", { title: "Page", markdown: "" });
        const plainId = ((await plain.json()) as { id: string }).id;
        expect((await send(`/nodes/${plainId}/attributes/ink_data`, "PUT", { value: encodeInk(page([[[1, 1], [2, 2]]], "f")) })).status).toBe(200);
        const other = ((await (await send("/nodes", "POST", { title: "Other", markdown: "text" })).json()) as { id: string }).id;

        const before = await snapshot();
        expect(before.counts.ink_strokes).toBe(5 + 3 + 1); // the two PDF notes' last saves, the handwriting page
        expect(compare(before, await snapshot(), {}).lines.filter((l) => l.startsWith("✗"))).toEqual([]); // before the conversion: passes

        const report = await convertPdfNotes({ dryRun: false, workspaceId });
        expect(report.notes.filter((n) => n.outcome === "converted")).toHaveLength(2);
        const after = await snapshot();
        expect(after.counts.ink_strokes).toBe(before.counts.ink_strokes);
        expect(after.counts.ink_data_rows).toBe(before.counts.ink_data_rows! - 2); // the rows did move: the total spans them
        expect(after.counts.note_ink_rows).toBe(before.counts.note_ink_rows! + 2);
        const across = compare(before, after, {});
        expect(across.lines.filter((l) => l.startsWith("✗"))).toEqual([]);
        expect(across.lines.some((l) => l.includes("PDF 頁面轉換"))).toBe(true);
        expect(compare(after, await snapshot(), {}).failures).toBe(0); // after the conversion: passes

        // negative control 1: a conversion that dropped a stroke (page 3's) fails on the ink total, whatever it declares
        const kept = (await attrs(pdf)).note_ink!;
        const pages = pagesOf(kept);
        const lossy = encodeInk(noteDoc({ ...pages, pages: { ...pages.pages, "pdf:3": { ...pages.pages["pdf:3"]!, doc: { ...pages.pages["pdf:3"]!.doc, strokes: [] } } } })!);
        await damage(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'note_ink'`, [pdf, lossy]);
        const lost = compare(before, await snapshot(), {});
        expect(lost.lines.filter((l) => l.startsWith("✗"))).toEqual([expect.stringContaining("筆跡的筆畫")]);
        await damage(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'note_ink'`, [pdf, kept]);

        // negative control 2: the conversion declares the bodies of the notes it converted, not any other note's
        await damage(`UPDATE content_nodes SET markdown = 'changed' WHERE id = $1`, [other]);
        const body = compare(before, await snapshot(), {});
        expect(body.lines.filter((l) => l.startsWith("✗"))).toEqual([expect.stringContaining("內文雜湊改變")]);
      });
    } finally {
      workspaceId = ownWorkspace;
      actor = ownActor;
      if (holder) holder.opened = ownPglite;
    }
  }, 180_000);
});
