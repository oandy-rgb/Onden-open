// A note made from a PDF, in the shape where the PDF is the note's own pages (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md
// §0, §3, step 2): ONE create request carries the list of pages, the PDF's text (`pdf_text`, not the body) and the tabs — 「PDF」 (the
// 手寫 tab) first and a hidden 「內容」. The server keeps the tabs as asked, refuses a tab it would refuse by hand, keeps the text out of
// every event row (by hash, like a drawing), lets the upload be owned through the list, and an agent reads the text.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { callTool } from "../services/agentTools/index.js";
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

/** What the frontend sends (lib/pdf/pdfNote.ts pagesNoteInput) for a file stored at `file`. */
function pdfNoteBody(file: string, texts: Record<string, string>, views: unknown[] = [
  { layout: "handwriting", name: "PDF", pin_order: 0 },
  { layout: "content", name: "Content", pin_order: 1, layout_config: { hidden: true } },
]) {
  return {
    space_id: defaultSpaceId, title: `paper ${stamp}`, markdown: "",
    attributes: [
      { key: "note_pages", value: JSON.stringify({ version: 1, runs: [{ id: "run-1", kind: "pdf", file, from: 1, to: null }] }) },
      { key: "pdf_text", value: JSON.stringify(texts) },
    ],
    views,
  };
}
async function create(body: Record<string, unknown>): Promise<Response> {
  return req("/api/nodes", { method: "POST", json: body });
}
type View = { id: string; layout: string; name: string; pin_order: number; layout_config: Record<string, unknown> };
async function viewsOf(id: string): Promise<{ views: View[]; content_tab_removable: boolean }> {
  const res = await req(`/api/nodes/${id}/views`);
  expect(res.status).toBe(200);
  return res.json() as Promise<{ views: View[]; content_tab_removable: boolean }>;
}
const exists = async (id: string) => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [id])).rows.length > 0;
const newFile = async (name: string) => {
  const file = `${stamp}-${name}.pdf`;
  await q(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1, $2, (SELECT id FROM actors WHERE workspace_id = $2 LIMIT 1))`, [file, workspaceId]);
  return file;
};

beforeAll(async () => {
  if (!isTestDb) return;
  await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
  workspaceId = await getWorkspaceId();
  defaultSpaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [workspaceId])).rows[0]!.id;
});

describe.skipIf(!isTestDb)("a note made from a PDF is its pages", () => {
  it("one request: the pages, the text out of the body, 「PDF」 first and 「內容」 hidden", async () => {
    const file = await newFile("one-request");
    const res = await create(pdfNoteBody(`/api/media/${file}`, { "run-1:1": "Abstract of the paper" }));
    expect(res.status, await res.clone().text()).toBe(201);
    const node = (await res.json()) as { id: string; markdown: string; collection_views: View[] };
    expect(node.markdown).toBe("");
    // The answer already lists the tabs, so the device that made the note draws them at once.
    expect(node.collection_views.map((v) => v.layout).sort()).toEqual(["content", "handwriting"]);
    const { views, content_tab_removable } = await viewsOf(node.id);
    const [first, second] = [...views].sort((a, b) => a.pin_order - b.pin_order);
    expect(first).toMatchObject({ layout: "handwriting", name: "PDF", pin_order: 0 });
    expect(second).toMatchObject({ layout: "content", pin_order: 1, layout_config: { hidden: true } });
    expect(content_tab_removable).toBe(true);
    // The upload is owned by the note through its list of pages (mediaOwners claimUploadedMedia reads every attribute value).
    expect((await q<{ node_id: string | null }>(`SELECT node_id::text FROM media_uploads WHERE filename = $1`, [file])).rows[0]?.node_id).toBe(node.id);
  });

  it("negative control: a note made without tabs has no tab records (every note made before is unchanged)", async () => {
    const res = await create({ space_id: defaultSpaceId, title: `plain ${stamp}`, markdown: "x" });
    expect(res.status).toBe(201);
    const { views } = await viewsOf(((await res.json()) as { id: string }).id);
    expect(views).toEqual([]);
  });

  it("a hidden 「內容」 asked for with no other tab is shown: the page always has a tab", async () => {
    const res = await create(pdfNoteBody("/api/media/none.pdf", {}, [{ layout: "content", name: "Content", layout_config: { hidden: true } }]));
    expect(res.status).toBe(201);
    const { views, content_tab_removable } = await viewsOf(((await res.json()) as { id: string }).id);
    expect(views).toHaveLength(1);
    expect(views[0]!.layout_config.hidden).toBeUndefined();
    expect(content_tab_removable).toBe(false);
  });

  it("tabs it would refuse leave no note: a layout that is not a tab, two tabs of one name, two 「內容」", async () => {
    for (const views of [
      [{ layout: "not-a-layout", name: "X" }],
      [{ layout: "handwriting", name: "PDF" }, { layout: "handwriting", name: "PDF" }],
      [{ layout: "content", name: "Content" }, { layout: "content", name: "Content" }],
    ]) {
      const body = { ...pdfNoteBody("/api/media/x.pdf", {}, views), id: crypto.randomUUID() };
      expect((await create(body)).status, JSON.stringify(views)).toBe(400);
      expect(await exists(body.id)).toBe(false);
    }
  });

  it("the PDF's text is kept out of the event rows (by hash, like a drawing); another attribute's value stays inline", async () => {
    const text = { "run-1:1": "A".repeat(5000) };
    const res = await create({ ...pdfNoteBody("/api/media/hash.pdf", text), attributes: [...pdfNoteBody("/api/media/hash.pdf", text).attributes, { key: "mood", value: "calm" }] });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { id: string }).id;
    const events = (await q<{ key: string; inline: string | null; ref: string | null }>(
      `SELECT payload->>'key' AS key, payload->>'value' AS inline, payload->>'value_ref' AS ref FROM domain_events WHERE target_id = $1 AND event_type = 'ATTRIBUTE_SET'`, [id])).rows;
    const pdfText = events.find((e) => e.key === "pdf_text")!;
    expect(pdfText.inline).toBeNull();
    expect((await q<{ content: string }>(`SELECT content FROM blobs WHERE hash = $1`, [pdfText.ref])).rows[0]?.content).toBe(JSON.stringify(text));
    expect(events.find((e) => e.key === "mood")).toMatchObject({ inline: "calm", ref: null });
  });

  it("an agent reads the text of a PDF note of either shape; a plain note says nothing of a PDF", async () => {
    const system = (await q<ActorCtx>(`SELECT id::text, name, type FROM actors WHERE workspace_id = $1 AND external_id = 'system'`, [workspaceId])).rows[0]!;
    const read = async (id: string) => callTool("getNode", { id }, { actor: system, workspaceId, dryRun: false }) as Promise<{ markdown: string; pdf_note?: string; pdf_text?: string }>;
    const made = await create(pdfNoteBody("/api/media/agent.pdf", { "run-1:1": "first page words", "run-1:2": "second page words" }));
    const pages = await read(((await made.json()) as { id: string }).id);
    expect(pages.pdf_text).toBe("first page words\nsecond page words");
    expect(pages.pdf_note).toContain("pdf_text");
    expect(pages.markdown).toBe("");
    // A note made before: the text is its body, as it was.
    const old = await create({ space_id: defaultSpaceId, title: `old ${stamp}`, markdown: "```\nold words\n```\n", attributes: [{ key: "pdf_url", value: "/api/media/old.pdf" }] });
    const before = await read(((await old.json()) as { id: string }).id);
    expect(before.pdf_note).toContain("Its body holds");
    expect(before.pdf_text).toBeUndefined();
    const plain = await create({ space_id: defaultSpaceId, title: `not a pdf ${stamp}`, markdown: "words" });
    const none = await read(((await plain.json()) as { id: string }).id);
    expect(none.pdf_note).toBeUndefined();
    expect(none.pdf_text).toBeUndefined();
  });
});
