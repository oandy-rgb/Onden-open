// A PDF page's text WITH where it is (`pdf_lines`, @onden/markdown/note-pages pdfLines.ts) on the server: the one format for a file's
// own text layer and for text recognised on a scanned page. A value that is not that format is refused; its event rows keep it by
// hash (like `pdf_text`); an agent is not shown it but is told how many pages were recognised (and that they may be misread); the
// Markdown export leaves it out; an undo of a write puts the earlier value back.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { callTool } from "../services/agentTools/index.js";
import { gatherNodes } from "../services/harness/scope.js";
import { exportedNoteFile } from "../services/exportZip.js";
import type { ActorCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { letAiIn } from "./helpers/spaceFixtures.js";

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

async function newNote(title: string, attributes: Array<{ key: string; value: string }> = []): Promise<string> {
  const res = await req("/api/nodes", { method: "POST", json: { space_id: defaultSpaceId, title: `${title} ${stamp}`, markdown: "", attributes } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const put = (id: string, key: string, value: string) => req(`/api/nodes/${id}/attributes/${key}`, { method: "PUT", json: { value, value_type: "text", is_inheritable: false } });
const stored = async (id: string, key: string) => (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, key])).rows[0]?.value ?? null;

const pages = list([{ id: "r1", kind: "pdf", file: "/api/media/scan.pdf", from: 1, to: null }]);
function list(runs: unknown[]) { return JSON.stringify({ version: 1, runs }); }
const printed = { source: "pdf", lines: [{ text: "printed words", box: [100, 80, 400, 14] }] };
const scanned = { source: "ocr", engine: "tesseract.js 7.0.0 chi_tra+eng", confidence: 84, lines: [{ text: "掃描的字", box: [90, 120, 300, 30] }] };

beforeAll(async () => {
  if (!isTestDb) return;
  await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
  workspaceId = await getWorkspaceId();
  defaultSpaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [workspaceId])).rows[0]!.id;
  await letAiIn(workspaceId, defaultSpaceId); // a note is sent to a model only from a space an AI is in
});

describe.skipIf(!isTestDb)("pdf_lines on the server", () => {
  it("takes the one format, refuses anything else (negative controls), and keeps a value in an event by hash", async () => {
    const id = await newNote("lines format");
    for (const bad of ["[1]", "not json", JSON.stringify({ "r1:1": { source: "scan", lines: [] } }), JSON.stringify({ "r1:1": { source: "pdf", lines: [{ text: "x", box: [1, 2] }] } })]) {
      expect((await put(id, "pdf_lines", bad)).status, bad).toBe(400);
    }
    expect(await stored(id, "pdf_lines")).toBeNull();
    const value = JSON.stringify({ "r1:1": printed, "r1:2": scanned });
    expect((await put(id, "pdf_lines", value)).status).toBe(200);
    expect(await stored(id, "pdf_lines")).toBe(value);
    const event = (await q<{ inline: string | null; ref: string | null }>(
      `SELECT payload->>'value' AS inline, payload->>'value_ref' AS ref FROM domain_events WHERE target_id = $1 AND event_type = 'ATTRIBUTE_SET' AND payload->>'key' = 'pdf_lines' ORDER BY id DESC LIMIT 1`, [id])).rows[0]!;
    expect(event.inline).toBeNull();
    expect((await q<{ content: string }>(`SELECT content FROM blobs WHERE hash = $1`, [event.ref])).rows[0]?.content).toBe(value);
  });

  it("stores a PDF's text without the characters a database cannot hold (it failed for good, with every change queued behind it)", async () => {
    const id = await newNote("text with nul");
    // The JSON text the app sends: the characters are escapes in it, so nothing before the database sees them.
    const text = JSON.stringify({ "r1:1": "pi \u0000(a|s)\u0000\u0000", "r1:2": "\ud83d half, \ud83d\ude00 whole", "r1:3": "typed \\u0000" });
    expect((await put(id, "pdf_text", text)).status).toBe(200);
    expect(JSON.parse((await stored(id, "pdf_text"))!)).toEqual({ "r1:1": "pi (a|s)", "r1:2": "\ufffd half, \ud83d\ude00 whole", "r1:3": "typed \\u0000" });
    const lines = (words: string) => JSON.stringify({ "r1:1": { ...printed, lines: [{ ...printed.lines[0], text: words }] } });
    expect((await put(id, "pdf_lines", lines("pi \u0000(a|s)"))).status).toBe(200);
    expect(await stored(id, "pdf_lines")).toBe(lines("pi (a|s)"));
    // A note made with such a text (a PDF added offline, sent when the device is back).
    const made = await newNote("made with nul", [{ key: "pdf_text", value: JSON.stringify({ "r1:1": "a\u0000b" }) }]);
    expect(await stored(made, "pdf_text")).toBe(JSON.stringify({ "r1:1": "ab" }));
    // Nothing to take out: kept byte for byte, spacing included (negative control).
    expect((await put(id, "pdf_text", '{ "r1:1": "plain" }')).status).toBe(200);
    expect(await stored(id, "pdf_text")).toBe('{ "r1:1": "plain" }');
  });

  it("a note made with its lines: an agent reads the text, is told which part was recognised, and never sees the lines", async () => {
    const id = await newNote("lines agent", [
      { key: "note_pages", value: pages },
      { key: "pdf_lines", value: JSON.stringify({ "r1:1": printed, "r1:2": scanned }) },
      { key: "pdf_text", value: JSON.stringify({ "r1:1": "printed words", "r1:2": "掃描的字" }) },
    ]);
    const system = (await q<ActorCtx>(`SELECT id::text, name, type FROM actors WHERE workspace_id = $1 AND external_id = 'system'`, [workspaceId])).rows[0]!;
    const node = await callTool("getNode", { id }, { actor: system, workspaceId, dryRun: false }) as { pdf_text?: string; pdf_note?: string; attributes: Array<{ key: string }> };
    expect(node.pdf_text).toBe("printed words\n掃描的字");
    expect(node.pdf_note).toContain("The text of 1 scanned page was recognised from the page picture (OCR)");
    expect(node.attributes.map((a) => a.key)).not.toContain("pdf_lines");
    // The AI panel's note block says the same (services/noteTextForAi.ts reads the lines too).
    const gathered = await gatherNodes(workspaceId, system, { ids: [id] });
    expect(gathered.blocks[0]).toContain("The text of 1 scanned page was recognised from the page picture (OCR)");
    expect(JSON.stringify(node.attributes)).not.toContain("box");
  });

  it("an undo of a write puts the earlier lines back (a page recognised, then undone)", async () => {
    const id = await newNote("lines undo", [{ key: "pdf_lines", value: JSON.stringify({ "r1:1": printed }) }]);
    const recognised = JSON.stringify({ "r1:1": printed, "r1:2": scanned });
    expect((await put(id, "pdf_lines", recognised)).status).toBe(200);
    // The event of THIS write, found by the hash of the value it wrote (its snapshot is kept by hash): event ids are not an order of
    // writes to rely on (the create's event can carry a later id than this write's under load).
    const eventId = (await q<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'ATTRIBUTE_SET' AND payload->>'key' = 'pdf_lines' AND payload->>'value_ref' = $2`,
      [id, sha256Hex(recognised)])).rows[0]!.id;
    const restored = await req(`/api/events/${eventId}/restore`, { method: "POST", json: {} });
    expect(restored.status).toBe(200);
    expect(JSON.parse((await stored(id, "pdf_lines"))!)).toEqual({ "r1:1": printed });
  });

  it("the Markdown export leaves it out of the frontmatter", () => {
    const file = exportedNoteFile({ id: "11111111-1111-1111-1111-111111111111", title: "T", slug: "t", tags: [] } as never, [
      { key: "pdf_lines", value: JSON.stringify({ "r1:1": printed }), source: "ui" },
      { key: "mood", value: "calm", source: "ui" },
    ], "body");
    expect(file).toContain("mood: calm");
    expect(file).not.toContain("pdf_lines");
    expect(file).not.toContain("printed words");
  });
});

// Two devices read different pages of one scanned PDF from the same stored value: the later save must not take the earlier
// one's pages away (#3424).
describe.skipIf(!isTestDb)("two devices save PDF page text made from the same value", () => {
  const save = (id: string, key: string, value: string, base: string | null) =>
    req(`/api/nodes/${id}/attributes/${key}`, { method: "PUT", json: { value, value_type: "text", is_inheritable: false, base_value: base ?? "" } });
  const line = (text: string) => ({ source: "ocr", lines: [{ text, box: [1, 2, 3, 4] }] });

  it("keeps both devices' pages in pdf_lines and pdf_text", async () => {
    const id = await newNote("two readers", [
      { key: "pdf_lines", value: JSON.stringify({ "r1:1": line("one") }) },
      { key: "pdf_text", value: JSON.stringify({ "r1:1": "one" }) },
    ]);
    const lines = await stored(id, "pdf_lines"), texts = await stored(id, "pdf_text");
    for (const [page, text] of [["r1:2", "two"], ["r1:3", "three"]] as const) {
      expect((await save(id, "pdf_lines", JSON.stringify({ "r1:1": line("one"), [page]: line(text) }), lines)).status).toBe(200);
      expect((await save(id, "pdf_text", JSON.stringify({ "r1:1": "one", [page]: text }), texts)).status).toBe(200);
    }
    expect(Object.keys(JSON.parse((await stored(id, "pdf_lines"))!))).toEqual(["r1:1", "r1:2", "r1:3"]);
    expect(JSON.parse((await stored(id, "pdf_text"))!)).toEqual({ "r1:1": "one", "r1:2": "two", "r1:3": "three" });
  });

  it("a deleted page stays deleted when the other device, which never saw the deletion, adds a page", async () => {
    const id = await newNote("delete and read", [{ key: "pdf_text", value: JSON.stringify({ "r1:1": "one", "r1:2": "two" }) }]);
    const texts = await stored(id, "pdf_text");
    expect((await save(id, "pdf_text", JSON.stringify({ "r1:1": "one" }), texts)).status).toBe(200);
    expect((await save(id, "pdf_text", JSON.stringify({ "r1:1": "one", "r1:2": "two", "r1:3": "three" }), texts)).status).toBe(200);
    expect(JSON.parse((await stored(id, "pdf_text"))!)).toEqual({ "r1:1": "one", "r1:3": "three" });
  });
});
