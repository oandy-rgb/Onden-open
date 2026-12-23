// Text search finds the text of a note's PDF pages (`pdf_text`, migration 245, services/textSearch.ts): a note made from a PDF the way the
// app makes one (one request: `note_pages`, `pdf_text`, an empty body) is found by a word of its pages, through the same /api/nodes/search
// and the same read scope as any note, with the sentence that matched as its snippet. Both engines (pgroonga where the extension is
// installed; the portable one always). Negative controls: a word that is in no page, the page keys of the stored JSON, the same text under
// another attribute, a note in a space the reader is not in, a note in the trash.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { pool, q, getWorkspaceId, withTransaction } from "../db.js";
import { searchNodes } from "../services/nodeSearch.js";
import { callTool } from "../services/agentTools/index.js";
import { resetTextSearchEngineChoice } from "../services/textSearch.js";
import { persistActor } from "./helpers/persistActor.js";
import { adminOnlySpace, putInSpace } from "./helpers/spaceFixtures.js";
import type { ActorCtx } from "../types.js";
import type { NodeSearchResult } from "../services/nodeSearch.js";
import { seedQ } from "./helpers/seedQ.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /_test\b/.test(DB);

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");

const NATIVE = { origin: "http://localhost" };
const request = (path: string, init: RequestInit & { json?: unknown } = {}) => {
  const { json, ...rest } = init;
  const headers: Record<string, string> = { ...NATIVE, ...(json !== undefined ? { "content-type": "application/json" } : {}) };
  return Promise.resolve(app.request(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body }));
};

const stamp = `${Date.now()}`;
// Letters only (each engine reads a number glued to a word its own way): a word no other test writes.
const tag = stamp.replace(/\d/g, (d) => "abcdefghij"[Number(d)]!);
const w = (s: string) => `${s}${tag}`;

describe.skipIf(!isTestDb)("text search reads a PDF's text (DB)", () => {
  let WS = "";
  let spaceId = "";
  let admin: ActorCtx = { id: "", name: "PDF search admin", role: "admin", type: "human" };
  let viewer: ActorCtx = { id: "", name: "PDF search viewer", role: "viewer", type: "agent" };
  const ids: Record<string, string> = {};

  /** A note made from a PDF as the app makes it (frontend lib/pdf/pdfNote.ts): the pages and their text, an empty body. */
  async function pdfNote(key: string, pages: Record<string, string>): Promise<string> {
    const res = await request("/api/nodes", {
      method: "POST",
      json: {
        space_id: spaceId, title: `${key} ${tag}.pdf`, markdown: "",
        attributes: [
          { key: "note_pages", value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: `/api/media/${key}.pdf`, from: 1, to: null }] }) },
          { key: "pdf_text", value: JSON.stringify(pages) },
        ],
      },
    });
    expect(res.status).toBe(201);
    ids[key] = ((await res.json()) as { id: string }).id;
    return ids[key]!;
  }
  async function note(key: string, title: string, markdown: string): Promise<string> {
    const res = await request("/api/nodes", { method: "POST", json: { space_id: spaceId, title, markdown } });
    expect(res.status).toBe(201);
    ids[key] = ((await res.json()) as { id: string }).id;
    return ids[key]!;
  }
  const route = async (query: string): Promise<NodeSearchResult[]> => {
    const res = await request(`/api/nodes/search?q=${encodeURIComponent(query)}`);
    expect(res.status).toBe(200);
    return (await res.json()) as NodeSearchResult[];
  };
  const found = async (query: string, actor: ActorCtx = admin) => (await searchNodes(WS, query, actor, 50)).map((r) => r.id);

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    WS = await getWorkspaceId();
    spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
    admin = await persistActor(WS, admin);
    viewer = await persistActor(WS, viewer);

    await pdfNote("lecture", {
      "r1:1": `Chapter one\n${w("photosynthesis")} happens in the ${w("chloroplast")} of a leaf.`,
      "r1:2": `${w("respiration")} is the other half.`,
    });
    // One letter inside a longer word of its pages (`qq`), next to a word no other test writes: a 1–2 letter Latin term is a substring in both engines.
    await pdfNote("shortLetter", { "r1:1": `${w("shortword")} ends in qq` });
    // A word of the stored JSON that is not text a person reads: the page key, and a word right after a line break (`\n…` in JSON).
    await pdfNote("keys", { [`${w("pagekey")}:1`]: `first line\n${w("startsline")} second line` });
    // The same word in the body of a note: it comes before the note that has it only in its PDF text.
    await note("bodyHit", `Biology ${tag}`, `Notes on ${w("respiration")} in cells.`);
    // The word under another attribute is not PDF text.
    const other = await note("otherAttr", `Other ${tag}`, "nothing here");
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'summary', $3)`, [WS, other, JSON.stringify({ a: w("elsewhere") })]);
    // A PDF in a space only the admin is in.
    const secret = await pdfNote("secret", { "r1:1": `${w("classified")} findings` });
    await putInSpace(secret, await adminOnlySpace(WS, `pdf-secret-${stamp}`, [admin.id]));
    // A PDF in the trash.
    await pdfNote("trashed", { "r1:1": `${w("discarded")} draft` });
    // A stored value that is not a page map (the writer refuses one; a row from before could hold it): it holds no text, and neither
    // its write nor a search fails on it.
    const broken = await note("broken", `Broken ${w("brokenpdf")}`, "");
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'pdf_text', $3)`, [WS, broken, `{"r1:1": "${w("unclosed")}`]);
  });

  afterAll(() => {
    delete process.env.ONDEN_SEARCH_ENGINE;
    resetTextSearchEngineChoice();
  });

  describe.each(["portable", "pgroonga"] as const)("%s engine", (engine) => {
    let available = true;
    beforeAll(async () => {
      available = engine === "portable" || (await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`)).rows.length > 0;
      process.env.ONDEN_SEARCH_ENGINE = engine;
      resetTextSearchEngineChoice();
    });
    const run = (fn: () => Promise<void>) => async () => { if (available) await fn(); };

    it("finds a PDF note by a word of its pages, and shows the sentence that matched", run(async () => {
      const results = await route(w("chloroplast"));
      expect(results.map((r) => r.id)).toEqual([ids.lecture]);
      const snippet = results[0]!.snippet!;
      expect(snippet.text).toContain(`happens in the ${w("chloroplast")} of a leaf.`);
      expect(snippet.ranges.map(([from, to]) => snippet.text.slice(from, to).toLowerCase())).toContain(w("chloroplast").toLowerCase());
      // Two words on two different pages: the whole query holds in the PDF text, as it would in a body.
      expect(await found(`${w("photosynthesis")} ${w("respiration")}`)).toEqual([ids.lecture]);
    }));

    it("a note that has the word in its body comes first; a PDF-only hit after it", run(async () => {
      expect(await found(w("respiration"))).toEqual([ids.bodyHit, ids.lecture]);
      // The body's own snippet, not the PDF's.
      const [first] = await route(w("respiration"));
      expect(first!.snippet!.text).toContain("in cells");
    }));

    it("the body hit still comes first when the planner cannot use any index (neither note has a text-index score)", run(async () => {
      const ranked = await withTransaction(async () => {
        await q("SET LOCAL enable_indexscan = off");
        await q("SET LOCAL enable_bitmapscan = off");
        return found(w("respiration"));
      });
      expect(ranked).toEqual([ids.bodyHit, ids.lecture]);
    }));

    it("one or two Latin letters are a substring of the PDF text too (the same answer whichever plan the engine's index gives)", run(async () => {
      expect(await found(`${w("shortword")} q`)).toEqual([ids.shortLetter]);
      expect(await found(`${w("shortword")} qq`)).toEqual([ids.shortLetter]);
      expect(await found("qq")).toContain(ids.shortLetter); // a short word alone, which a text index could answer
      expect(await found(`${w("shortword")} z`)).toEqual([]);
    }));

    it("reads the text a person reads: a word that starts a line is found, the page keys are not", run(async () => {
      expect(await found(w("startsline"))).toEqual([ids.keys]);
      expect(await found(w("pagekey"))).toEqual([]);
    }));

    it("negative controls: a word in no page, the same word under another attribute, a stored value that is not a page map", run(async () => {
      expect(await found(w("mitochondria"))).toEqual([]);
      expect(await found(w("elsewhere"))).toEqual([]);
      expect(await found(w("unclosed"))).toEqual([]);
      expect(await found(w("brokenpdf"))).toEqual([ids.broken]);
    }));

    it("the read scope is the same as for any note: a space the reader is not in hides it", run(async () => {
      expect(await found(w("classified"), admin)).toEqual([ids.secret]);
      expect(await found(w("classified"), viewer)).toEqual([]);
      // The agent's search tool, as the viewer: same answer.
      const asViewer = await callTool("searchNodes", { query: w("classified") }, { actor: viewer, workspaceId: WS, dryRun: false }) as { results?: Array<{ id: string }> } | Array<{ id: string }>;
      expect(JSON.stringify(asViewer)).not.toContain(ids.secret!);
    }));
  });

  it("a PDF note in the trash is not found (both engines); before the delete it was", async () => {
    for (const engine of ["portable", "pgroonga"] as const) {
      if (engine === "pgroonga" && (await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`)).rows.length === 0) continue;
      process.env.ONDEN_SEARCH_ENGINE = engine;
      resetTextSearchEngineChoice();
      expect(await found(w("discarded"))).toEqual([ids.trashed]);
    }
    expect((await request(`/api/nodes/${ids.trashed}`, { method: "DELETE" })).status).toBeLessThan(300);
    for (const engine of ["portable", "pgroonga"] as const) {
      if (engine === "pgroonga" && (await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`)).rows.length === 0) continue;
      process.env.ONDEN_SEARCH_ENGINE = engine;
      resetTextSearchEngineChoice();
      expect(await found(w("discarded"))).toEqual([]);
      expect((await route(w("discarded"))).map((r) => r.id)).toEqual([]);
    }
  });
});
