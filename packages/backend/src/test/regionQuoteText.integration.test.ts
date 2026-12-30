// The text inside a quoted area of a PDF page (`![[筆記|ink=頁@x,y,w,h]]`; services/regionQuotes.ts over the shared rule
// @onden/markdown pdfAreaText) reaches every reader of the quoting note: an agent's getNode (region_quotes), the AI panel's note block
// (`引用內容：…` after the embed), search (the quoting note is found by the quoted words; a hit in the PDF's own text says its page and
// line), the published site (a quote line after the embed). A reader who may not read the quoted note gets none of it.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { callTool } from "../services/agentTools/index.js";
import { gatherNodes } from "../services/harness/scope.js";
import { regionQuotesOf } from "../services/regionQuotes.js";
import { carryEmbeddedPictures, serveDrawingEmbeds } from "../modules/website/publishing/drawingEmbeds.js";
import { searchNodes } from "../services/nodeSearch.js";
import { seedQ } from "./helpers/seedQ.js";
import { persistActor } from "./helpers/persistActor.js";
import { adminOnlySpace, letAiIn, putInSpace } from "./helpers/spaceFixtures.js";
import type { ActorCtx } from "../types.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");

function req(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
  const { json, ...rest } = init;
  const headers: Record<string, string> = { origin: "http://localhost", ...(rest.headers as Record<string, string> | undefined) };
  if (json !== undefined) headers["content-type"] = "application/json";
  return Promise.resolve(app.request(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body }));
}

const stamp = `${Date.now()}`;
let workspaceId = "";
let defaultSpaceId = "";
let system: ActorCtx;

// A scanned page: two recognised lines. The words "photosynthesis" + stamp are only in the picture's second line.
const WORD = `photosynthesis${stamp}`;
const lines = { "r1:1": { source: "ocr", lines: [
  { text: "Mitochondria make energy", box: [100, 100, 480, 40] },
  { text: `${WORD} turns light`, box: [100, 300, 480, 40] },
] } };
const PDF_TITLE = `Scanned ${stamp}`;
/** The area of the second line only. */
const AREA = "ink=r1:1@90,280,520,80";

async function create(title: string, markdown: string, attributes: Array<{ key: string; value: string }> = []): Promise<string> {
  const res = await req("/api/nodes", { method: "POST", json: { space_id: defaultSpaceId, title, markdown, attributes } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

let pdfId = "", quotingId = "", byIdQuote = "";
beforeAll(async () => {
  if (!isTestDb) return;
  await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
  workspaceId = await getWorkspaceId();
  defaultSpaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [workspaceId])).rows[0]!.id;
  system = (await q<ActorCtx>(`SELECT id::text, name, type FROM actors WHERE workspace_id = $1 AND external_id = 'system'`, [workspaceId])).rows[0]!;
  await letAiIn(workspaceId, defaultSpaceId); // a note is sent to a model only from a space an AI is in
  pdfId = await create(PDF_TITLE, "", [
    { key: "note_pages", value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/scan.pdf", from: 1, to: null }] }) },
    { key: "pdf_lines", value: JSON.stringify(lines) },
    { key: "pdf_text", value: JSON.stringify({ "r1:1": `Mitochondria make energy\n${WORD} turns light` }) },
  ]);
  quotingId = await create(`Quoting ${stamp}`, `My notes.\n\n![[${PDF_TITLE}|${AREA}]]\n\nMore of mine.`);
  byIdQuote = await create(`Quoting by id ${stamp}`, `![[onden://node/${pdfId}|ink=r1:1@90,80,520,80]]`);
});

describe.skipIf(!isTestDb)("the text inside a quoted area of a PDF page", () => {
  it("getNode gives it beside the text, which stays exactly as stored (by title and by id)", async () => {
    const node = await callTool("getNode", { id: quotingId }, { actor: system, workspaceId, dryRun: false }) as { markdown: string; region_quotes?: Array<{ embed: string; text: string }> };
    expect(node.markdown).toBe(`My notes.\n\n![[${PDF_TITLE}|${AREA}]]\n\nMore of mine.`);
    expect(node.region_quotes).toEqual([{ embed: `![[${PDF_TITLE}|${AREA}]]`, text: `${WORD} turns light` }]);
    const byId = await callTool("getNode", { id: byIdQuote }, { actor: system, workspaceId, dryRun: false }) as { region_quotes?: Array<{ text: string }> };
    expect(byId.region_quotes?.map((r) => r.text)).toEqual(["Mitochondria make energy"]);
  });

  it("the AI panel's note block has 「引用內容：…」 right after the embed", async () => {
    const gathered = await gatherNodes(workspaceId, system, { ids: [quotingId] });
    expect(gathered.blocks[0]).toContain(`![[${PDF_TITLE}|${AREA}]]\n引用內容：${WORD} turns light`);
  });

  it("negative control: a reader who may not read the quoted note gets no quote", async () => {
    const [quotes] = await regionQuotesOf(workspaceId, async () => new Set<string>(), [{ noteId: quotingId, markdown: `![[${PDF_TITLE}|${AREA}]]` }]);
    expect(quotes).toEqual([]);
    // A quoted area off the lines has no text, so no quote either.
    const [off] = await regionQuotesOf(workspaceId, async (ids) => new Set(ids), [{ noteId: quotingId, markdown: `![[${PDF_TITLE}|ink=r1:1@600,600,100,100]]` }]);
    expect(off).toEqual([]);
  });

  it("search finds the quoting note by a word only in the picture, and the PDF note with the page and line of the hit", async () => {
    const res = await req(`/api/nodes/search?q=${encodeURIComponent(WORD)}`);
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ id: string; quoted?: boolean; pdf_hit?: { page: string; y: number }; snippet: { text: string } | null }>;
    const pdf = rows.find((r) => r.id === pdfId);
    expect(pdf?.pdf_hit).toEqual({ page: "r1:1", y: 300 });
    const quoting = rows.find((r) => r.id === quotingId);
    expect(quoting).toMatchObject({ quoted: true });
    expect(quoting?.snippet?.text).toContain(WORD);
    // The note that quotes another area (the first line) is not found by this word.
    expect(rows.find((r) => r.id === byIdQuote)).toBeUndefined();
  });

  it("the published site writes the text after the embed (both notes published)", async () => {
    const nodes = [
      { id: pdfId, title: PDF_TITLE, slug: `scanned-${stamp}`, markdown: "" },
      { id: quotingId, title: `Quoting ${stamp}`, slug: `quoting-${stamp}`, markdown: `![[${PDF_TITLE}|${AREA}]]` },
    ];
    await carryEmbeddedPictures(workspaceId, nodes, null, undefined);
    // Carried beside the note with the PDF note it is read from (taken down with it: publishQuotedPdfText.integration.test.ts), written
    // at the serve.
    expect((nodes[1] as { quotes?: unknown }).quotes).toEqual([{ key: "q1", source_node_id: pdfId, text: `${WORD} turns light` }]);
    serveDrawingEmbeds(nodes, () => true, { privateText: "（未公開）", drawingAlt: "手繪圖" });
    // The site cannot draw a PDF page: the embed itself goes as before (nothing), its words stay.
    expect(nodes[1]!.markdown).toBe(`\n\n> 引用內容：${WORD} turns light\n`);
  });
});

describe.skipIf(!isTestDb)("search by the text inside a quoted area: the reader's scope and the whole query", () => {
  let viewer: ActorCtx, admin: ActorCtx;
  let hidden: string[] = [], crossSpaceQuoting = "";
  const WORD2 = `chlorophyll${stamp}`;
  /** A scanned PDF note whose page has `text` on the line inside AREA. */
  const scan = (title: string, text: string) => create(title, "", [
    { key: "note_pages", value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/closed.pdf", from: 1, to: null }] }) },
    { key: "pdf_lines", value: JSON.stringify({ "r1:1": { source: "ocr", lines: [{ text, box: [100, 300, 480, 40] }] } }) },
  ]);
  beforeAll(async () => {
    viewer = await persistActor(workspaceId, { id: "", name: "Quote viewer", role: "viewer", type: "agent" });
    admin = await persistActor(workspaceId, { id: "", name: "Quote admin", role: "admin", type: "agent" });
    const closed = await adminOnlySpace(workspaceId, `quotes-closed-${stamp}`, [admin.id]);
    // A space the viewer is not in: a scan holding the same word, and notes quoting it (a link names a note of its own space),
    // all changed after the viewer's own quoting note.
    const closedScan = await scan(`Closed scan ${stamp}`, `${WORD} turns light`);
    await putInSpace(closedScan, closed);
    // More of them than one search looks at (QUOTING_NOTES_SCANNED, 200 of the most recently changed).
    hidden = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, space_id, source_type, node_type, title, slug, markdown)
       SELECT $1, $2, 'manual', 'content', 'Closed quoting ' || g || ' ${stamp}', 'closed-quoting-${stamp}-' || g, $3
         FROM generate_series(1, 210) g RETURNING id::text`,
      [workspaceId, closed, `![[onden://node/${closedScan}|${AREA}]]`])).rows.map((r) => r.id);
    // A scan in that space quoted from the viewer's space by id.
    const otherScan = await scan(`Closed scan two ${stamp}`, `${WORD2} is green`);
    await putInSpace(otherScan, closed);
    crossSpaceQuoting = await create(`Quoting the closed scan ${stamp}`, `![[onden://node/${otherScan}|${AREA}]]`);
  });

  const quotedIds = async (query: string, actor: ActorCtx) =>
    (await searchNodes(workspaceId, query, actor, 30)).filter((r) => r.quoted).map((r) => r.id);

  it("notes the reader cannot read do not take the scanned places: the reader's own quoting note is still found", async () => {
    const forViewer = await quotedIds(WORD, viewer);
    expect(forViewer).toContain(quotingId);
    for (const id of hidden) expect(forViewer).not.toContain(id);
  });

  it("negative control: a quoting note the reader cannot read is not in the reader's results (it is in a member's)", async () => {
    const forViewer = await quotedIds(WORD, viewer);
    for (const id of hidden) expect(forViewer).not.toContain(id);
    // A member's page of results has them (more than a page: some, not all).
    const forAdmin = await quotedIds(WORD, admin);
    expect(forAdmin.filter((id) => hidden.includes(id)).length).toBeGreaterThan(0);
  });

  it("negative control: a PDF note in a space the reader cannot read, quoted from the reader's space, gives the reader no hit", async () => {
    expect(await quotedIds(WORD2, viewer)).not.toContain(crossSpaceQuoting);
    // A link names a note of its own space only (wikilinkTargets), so the quoted words do not cross spaces for anyone.
    expect(await quotedIds(WORD2, admin)).not.toContain(crossSpaceQuoting);
  });

  it("the whole query must hold in the quoted text, as in the text search", async () => {
    // Both words are in the area.
    expect(await quotedIds(`${WORD} turns`, system)).toContain(quotingId);
    // "Mitochondria" is on the page but not in the area: one word of two is not a hit.
    expect(await quotedIds(`${WORD} Mitochondria`, system)).not.toContain(quotingId);
    // An excluded word that is in the area.
    expect(await quotedIds(`${WORD} -light`, system)).not.toContain(quotingId);
    // `a OR b`: one of them is enough.
    expect(await quotedIds(`nosuchword${stamp} OR ${WORD}`, system)).toContain(quotingId);
  });
});
