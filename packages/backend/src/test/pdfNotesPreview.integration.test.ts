// scripts/pdf-notes-preview.sql: the read-only report an owner reads before approving the PDF-notes conversion
// (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md, section 5).
//   (a) every number is right for notes in the old shape: ink, highlights, body, links, files, trash;
//   (b) the output has only labels and numbers: no title, body text, id or file name;
//   (c) the script changes nothing: it opens a READ ONLY transaction, a write spliced into it fails, and the row counts are the same after;
//   (d) a value that is not JSON is counted, not fatal.
// The report counts the whole database and other tests may leave PDF notes behind. The numbers of (a) are read from the same script
// limited to this file's notes (ownNotes), so a note another test left cannot move them. Lines this file has no note for are checked
// as the difference between a run before and a run after this file's notes are seeded. SAFETY: only runs against a *_test database.

import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getWorkspaceId, q, withReadSnapshot } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { updateNode } from "../services/nodeUpdate.js";
import { systemActorFor } from "../spine/systemJobs.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { makeSpace } from "./helpers/spaceFixtures.js";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = readFileSync(resolve(here, "../../scripts/pdf-notes-preview.sql"), "utf8");

/** The statements a person runs with psql: the one SELECT between BEGIN READ ONLY and ROLLBACK. */
const BEGIN = "BEGIN READ ONLY;";
const END = "ROLLBACK;";
const select = (script: string) => script.slice(script.indexOf(BEGIN) + BEGIN.length, script.lastIndexOf(END));

type Line = { k: string; item: string; live: string | null; trashed: string | null };
type Report = Map<string, Line>;
/** The script with its PDF notes limited to the given ids: the rest of it (children, links, embeds, files) is unchanged. */
const PDF_NOTES = "    FROM content_nodes c\n    JOIN node_attributes u ON u.node_id = c.id AND u.key = 'pdf_url'\n),";
const ownNotes = (noteIds: string[]) => {
  if (!SCRIPT.includes(PDF_NOTES)) throw new Error("pdf-notes-preview.sql: the pdf CTE's FROM changed; update PDF_NOTES in this test");
  for (const id of noteIds) if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not a note id: ${id}`);
  return SCRIPT.replace(PDF_NOTES, PDF_NOTES.replace("\n),", `\n   WHERE c.id = ANY('{${noteIds.join(",")}}'::uuid[])\n),`));
};
/** Runs the script's SELECT the way psql does after `BEGIN READ ONLY`: in a read-only transaction. */
const run = async (script: string = SCRIPT): Promise<Report> => {
  const rows = await withReadSnapshot(async () => (await q<Line>(select(script))).rows);
  return new Map(rows.map((r) => [r.k, r]));
};
const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));

const TITLE_SECRET = "SECRET-TITLE (a+b) [x]";
const BODY_SECRET = "SECRET-BODY";
const stroke = (id: string) => ({ id, points: [[1, 1, 0.5], [9, 9, 0.5]], color: "#000", size: 4, toolId: "pen" });
const doc = (ids: string[]) => ({ version: 1, strokes: ids.map(stroke), erased: {}, page: { width: 1000 } });
const unitPage = (n: number, ids: string[]) => ({ key: `pdf:${n}`, background: { kind: "pdf", page: n }, size: { width: 1000, height: 1414 }, doc: doc(ids) });
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

// The real write path for 10.2 / 10.3: a note made by POST /api/nodes and changed by updateNode, the way an upload and a person's save are.
let currentActor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api/nodes", nodesRouter);
registerShippedModules();

describe.skipIf(!isTestDatabase())("pdf-notes-preview.sql — the report before converting PDF notes (DB)", () => {
  let WS = "";
  let before: Report;
  let after: Report;
  let own: Report;
  let outputText = "";
  let rowCountsBefore: Record<string, number> = {};
  const fileNames: string[] = [];
  const ids: string[] = [];

  const counts = async () => {
    const out: Record<string, number> = {};
    for (const t of ["content_nodes", "node_attributes", "node_edges", "domain_events", "media_files", "blobs", "ink_manifests", "ink_chunks", "function_refs", "node_tags"]) {
      out[t] = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${t}`)).rows[0]!.n);
    }
    return out;
  };

  const inkValues = { n1: "", n3: "", n4: "", n5: "", n6: "" };

  beforeAll(async () => {
    await seedQ(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    WS = await getWorkspaceId();
    before = await run();
    const f1 = `shared-${randomUUID()}.pdf`, f3 = `missing-${randomUUID()}.pdf`, f6 = `trashed-${randomUUID()}.pdf`;
    fileNames.push(f1, f3, f6);
    for (const f of [f1, f6]) await seedQ(`INSERT INTO media_files (filename, workspace_id, uploader_actor_id, extension, origin) VALUES ($1, $2, 'test', '.pdf', 'upload')`, [f, WS]);

    const note = async (title: string, markdown: string, opts: { trashed?: boolean; parent?: string; type?: string } = {}) => {
      const id = (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, parent_id, deleted_at)
         VALUES ($1, 'manual', $2, $3, $4, $5, $6, ${opts.trashed ? "now()" : "NULL"}) RETURNING id::text`,
        [WS, opts.type ?? "content", title, `pv-${randomUUID()}`, markdown, opts.parent ?? null])).rows[0]!.id;
      ids.push(id);
      return id;
    };
    const attr = (id: string, key: string, value: string) =>
      seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1, $2, $3, $4, 'text', 'ui')`, [WS, id, key, value]);
    const edge = (from: string, to: string, type: string, status = "active") =>
      seedQ(`INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status) VALUES ($1, $2, $3, $4, $5)`, [WS, from, to, type, status]);
    const event = (target: string, type: string, payload: unknown) =>
      seedQ(`INSERT INTO domain_events (workspace_id, actor_type, actor_id, event_type, target_type, target_id, payload) VALUES ($1, 'user', 'test', $2, 'node', $3, $4::jsonb)`,
        [WS, type, target, JSON.stringify(payload)]);

    // N1: in use; the full old shape (both ink forms, six kinds of highlight record, text boxes, a picture, a manifest, history).
    const n1 = await note(TITLE_SECRET, BODY_SECRET + " " + "x".repeat(1200 - BODY_SECRET.length - 1));
    inkValues.n1 = JSON.stringify({
      version: 1, pages: { "1": doc(["a", "b", "c"]) },
      annotations: [{ id: "a1", type: "text" }, { id: "a2", type: "area" }, { id: "a3", type: "shape" }, { id: "a4", type: "drawing" }, { id: "a5" }, { id: "a6", type: "weird" }],
      units: { version: 1, pages: { "pdf:1": unitPage(1, ["a", "b", "c"]), "pdf:2": unitPage(2, []) } }, unitsFrom: "x",
    });
    await attr(n1, "pdf_url", `/api/media/${f1}`);
    await attr(n1, "ink_data", inkValues.n1);
    await attr(n1, "note_ink", JSON.stringify(doc([])));
    await attr(n1, "page_text", JSON.stringify({ v: 1, pages: { "pdf:1": { boxes: [{ id: "b1" }] }, "pdf:2": { boxes: [] } } }));
    await attr(n1, "page_images", JSON.stringify({ v: 1, pages: { "pdf:1": { images: [{ id: "i1" }] } } }));
    await attr(n1, "_published", "true");
    await attr(n1, "_pinned", "true");
    const tag = await note("a tag", "", { type: "class_tag" });
    await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [n1, tag]);
    const c1 = await note("highlight child", "", { parent: n1 });
    await attr(c1, "pdf_page", "1");
    await edge(c1, n1, "highlight_source");
    await note("plain child", "", { parent: n1 });
    const l1 = await note("links to the pdf notes", "");
    const l2 = await note("suggested link only", "");
    await edge(l1, n1, "knowledge_link");
    await edge(l2, n1, "knowledge_link", "suggested");
    await note("embeds it", `see ![[${TITLE_SECRET.toLowerCase()}|ink=pdf:1@0,0,10,10]]`);
    await note("embeds a longer title", `![[${TITLE_SECRET} longer]]`);
    const h1 = "1".repeat(64), h2 = "2".repeat(64);
    await seedQ(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, 400)`, [h1, "x".repeat(400)]);
    await seedQ(`INSERT INTO ink_manifests (workspace_id, node_id, hash, chunks, size_bytes) VALUES ($1, $2, $3, $4, 5000)`, [WS, n1, h2, Buffer.alloc(32)]);
    await seedQ(`INSERT INTO ink_chunks (workspace_id, node_id, hash, content, size_bytes) VALUES ($1, $2, $3, 'c', 100)`, [WS, n1, "3".repeat(64)]);
    await event(n1, "ATTRIBUTE_SET", { key: "ink_data", value_ref: h1 });
    await event(n1, "ATTRIBUTE_SET", { key: "ink_data", value_ref: h2 });
    await event(n1, "ATTRIBUTE_DELETED", { key: "ink_data" });
    await event(n1, "ATTRIBUTE_SET", { key: "note_ink", value_ref: h1 });

    // N2: in use, empty, the same file as N1.
    const n2 = await note("second note on the same file", "");
    await attr(n2, "pdf_url", `/api/media/${f1}`);

    // N3: the file has no upload row; ink that is not JSON; a long body that was saved after it was created.
    const n3 = await note("missing file", "y".repeat(70000));
    inkValues.n3 = "not json{";
    await attr(n3, "pdf_url", `/api/media/${f3}`);
    await attr(n3, "ink_data", inkValues.n3);
    await event(n3, "NODE_UPDATED", { body_hash: "z".repeat(64) });

    // N4: a pdf_url that is not a path of this site; ink_data that is a handwriting page, not a PDF envelope; a very short body.
    const n4 = await note("elsewhere", "tiny");
    inkValues.n4 = JSON.stringify(doc([]));
    await attr(n4, "pdf_url", "https://elsewhere.example/x.pdf");
    await attr(n4, "ink_data", inkValues.n4);

    // N5: in the trash; the older per-page ink with a requires list; the old pdf_annotations attribute; the file N1 and N2 use.
    const n5 = await note("trashed, older form", "z".repeat(2000), { trashed: true });
    inkValues.n5 = JSON.stringify({ version: 1, pages: { "1": doc(["a", "b"]) }, annotations: [{ id: "t", type: "text" }], requires: ["zzz"] });
    await attr(n5, "pdf_url", `/api/media/${f1}`);
    await attr(n5, "ink_data", inkValues.n5);
    await attr(n5, "pdf_annotations", JSON.stringify([{ id: "o" }]));

    // N6: in the trash; page units without unitsFrom; a handwriting tab; a child; a link.
    const n6 = await note("trashed, units only", "", { trashed: true });
    inkValues.n6 = JSON.stringify({ version: 1, pages: {}, units: { version: 1, pages: { "pdf:1": unitPage(1, ["a", "b", "c", "d"]) } } });
    await attr(n6, "pdf_url", `/api/media/${f6}`);
    await attr(n6, "ink_data", inkValues.n6);
    await seedQ(`INSERT INTO function_refs (workspace_id, function_id, instance, config, holder_node_id) VALUES ($1, 'handwriting', 'v1', '{}'::jsonb, $2)`, [WS, n6]);
    await note("trashed child", "", { parent: n6, trashed: true });
    await edge(l1, n6, "knowledge_link");

    // N7, N8: made by the real create path with the extracted text as the body, each with its own uploaded file.
    //   N7: only the title changed afterwards (a rename makes a version with the same body): the body is still the extracted text (10.2).
    //   N8: a person changed the text (10.3).
    //   N9: the system tidy job (its actor and the block-id migration's event, as services/blockIdMigration.ts writes) rewrote the text: not a person's text, still 10.2.
    currentActor = await persistActor(WS, { id: "x", name: "Preview owner", role: "admin", type: "human" } as ActorCtx);
    const space = await makeSpace(WS, `pdf-preview-${randomUUID()}`, [{ id: currentActor.id, role: "manager" }]);
    const made = async (title: string) => {
      const res = await app.request("/api/nodes", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ space_id: space, title, markdown: "Extracted text of the PDF." }) });
      expect(res.status).toBe(201);
      const id = ((await res.json()) as { id: string }).id;
      ids.push(id);
      const file = `made-${randomUUID()}.pdf`;
      fileNames.push(file);
      await seedQ(`INSERT INTO media_files (filename, workspace_id, uploader_actor_id, extension, origin) VALUES ($1, $2, 'test', '.pdf', 'upload')`, [file, WS]);
      await attr(id, "pdf_url", `/api/media/${file}`);
      return id;
    };
    const n7 = await made("lecture.pdf");
    await updateNode(WS, n7, { title: "lecture (renamed)" }, { actor: currentActor });
    // #2644: `ordinal` is a version's place inside its own transaction, not its place in the note's history (each save is a transaction of
    // its own, so both of N7's versions have 1). Give the rename the lower one: a report that orders a note's versions by ordinal reads the
    // rename as the first save, with no text before it, and calls it a person's change (10.3). The history's own order does not.
    await seedQ(`UPDATE note_versions SET ordinal = CASE WHEN kind = 'created' THEN 2 ELSE 1 END WHERE note_id = $1 AND unit = 'body'`, [n7]);
    const n8 = await made("slides.pdf");
    await updateNode(WS, n8, { markdown: "Extracted text of the PDF.\n\nMy own note under it." }, { actor: currentActor });
    const n9 = await made("handout.pdf");
    await updateNode(WS, n9, { markdown: "Extracted text of the PDF, tidied." }, { actor: systemActorFor("block-marker-repair"),
      keepUpdatedAt: true, event: { uiContext: "system.block_id_migration", cascadeLabel: "block-id-migration.cascade", backupPrefix: "NODE_UPDATED" } });

    rowCountsBefore = await counts();
    after = await run();
    own = await run(ownNotes(ids));
    outputText = JSON.stringify([...after.values()]);
  }, 120_000);

  const delta = (k: string, side: "live" | "trashed") => (num(after.get(k)?.[side]) ?? 0) - (num(before.get(k)?.[side]) ?? 0);
  const ofOwn = (k: string, side: "live" | "trashed") => num(own.get(k)?.[side]) ?? 0;

  it("counts what the notes in the old shape hold, notes in use and notes in the trash apart", () => {
    const expected: Record<string, [number, number]> = {
      "01": [7, 2],
      "02.1": [3, 2], "02.2": [1, 1], "02.3": [3, 4], "02.4": [1, 1],
      "02.5": [bytes(inkValues.n1) + bytes(inkValues.n3) + bytes(inkValues.n4), bytes(inkValues.n5) + bytes(inkValues.n6)],
      "02.7": [1, 0], "02.8": [1, 1], "02.9": [0, 1], "02.10": [1, 0], "02.11": [0, 1], "02.12": [0, 1], "02.13": [1, 0],
      "03.2": [1, 0], "03.3": [1, 0],
      "04.1": [3, 0], "04.2": [2, 0], "04.3": [400, 0], "04.4": [5000, 0], "04.5": [100, 0],
      "05.1": [1, 1], "05.2": [1, 0], "05.3": [1, 0], "05.4": [1, 0], "05.7": [1, 0], "05.8": [1, 0], "05.9": [0, 1],
      "05.10": [1, 0], "05.11": [1, 0],
      "06.1": [1, 1], "06.2": [1, 1], "06.3": [1, 0], "06.4": [1, 0], "06.5": [1, 0],
      "07": [1, 0],
      "08.1": [1, 0], "08.2": [0, 1], "08.3": [1, 0],
      "09.1": [1, 0], "09.2": [1, 0],
      "10.1": [6, 1], "10.2": [4, 1], "10.3": [2, 0], "10.4": [4, 0], "10.5": [1, 1], "10.6": [0, 0], "10.7": [1, 0],
      "11.1": [1, 0], "11.2": [2, 0],
      "12.0": [1, 1], "12.1": [2, 1], "12.2": [1, 1],
    };
    // All lines in one comparison, so a red names every line that is off (#2644 stopped at 10.2 and never showed 10.3).
    const got = Object.fromEntries(Object.keys(expected).map((k) => [k, [ofOwn(k, "live"), ofOwn(k, "trashed")]]));
    expect(got).toEqual(expected);
    // 11.3 counts a file used on both sides once; it has no trash column.
    expect(ofOwn("11.3", "live")).toBe(1);
    expect(after.get("11.3")!.trashed).toBeNull();
    // Every line this file has no note for did not move.
    for (const k of after.keys()) {
      if (k in expected || ["02.6", "03.1", "11.3"].includes(k)) continue;
      expect({ k, live: delta(k, "live"), trashed: delta(k, "trashed") }, `line ${k}`).toEqual({ k, live: 0, trashed: 0 });
    }
  });

  it("gives the largest value as a maximum and says what the database cannot count", () => {
    expect(num(after.get("02.6")!.live)).toBeGreaterThanOrEqual(bytes(inkValues.n1));
    expect(num(after.get("02.6")!.trashed)).toBeGreaterThanOrEqual(bytes(inkValues.n5));
    // The page total of the PDF files is unknown to the server: a missing number, never a zero.
    expect(after.get("03.1")).toMatchObject({ live: null, trashed: null });
  });

  it("a link by title or a longer title is told apart, and a suggested link is not a link", () => {
    expect(ofOwn("06.3", "live")).toBe(1); // "embeds it" only; "embeds a longer title" names another note
    expect(ofOwn("06.1", "live")).toBe(1); // the suggested link of the other note is left out
  });

  it("prints labels and numbers only: no title, body text, id or file name", () => {
    expect(outputText).not.toContain("SECRET");
    expect(outputText.toLowerCase()).not.toContain("secret");
    for (const id of ids) expect(outputText).not.toContain(id);
    for (const name of fileNames) expect(outputText).not.toContain(name);
    expect(outputText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    for (const line of after.values()) {
      expect(Object.keys(line).sort()).toEqual(["item", "k", "live", "trashed"]);
      expect(line.live === null || /^\d+$/.test(line.live)).toBe(true);
      expect(line.trashed === null || /^\d+$/.test(line.trashed)).toBe(true);
    }
  });

  it("changes nothing: a read-only transaction, no write statement, and the same rows after a run", async () => {
    expect(SCRIPT).toContain(BEGIN);
    expect(SCRIPT.trimEnd().endsWith(END)).toBe(true);
    const code = SCRIPT.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n").replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(insert|update|delete|create|alter|drop|truncate|grant|vacuum|copy|call|do)\b/i);
    expect(await counts()).toEqual(rowCountsBefore);
  });

  it("negative control: a write in the transaction the script runs in is refused", async () => {
    const write = () => withReadSnapshot(async () => {
      await q(select(SCRIPT));
      await q("UPDATE content_nodes SET title = title");
    });
    await expect(write()).rejects.toThrow(/read-only/i);
    // The refused transaction was discarded: the report still runs, and nothing moved.
    expect((await run()).size).toBe(after.size);
    expect(await counts()).toEqual(rowCountsBefore);
  });
});
