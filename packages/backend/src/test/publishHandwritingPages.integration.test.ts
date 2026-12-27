// A published handwriting note draws its own handwriting on its own page
// (modules/website/publishing/handwritingPages.ts): publish freezes each page as
// a media file owned by the note, the served page shows them as images after
// the note's text, and a takedown stops them at once. A PDF note is unchanged,
// and the strokes of a note that is not published never reach the snapshot.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { Hono } from "hono";
import { blankPageRecord, encodeInk, inkToSvg, noteDoc, INK_PAPER_COLOR, type InkDocument } from "@onden/markdown/ink";
import { insertBlankPage, pagedNoteShape } from "@onden/markdown/note-pages";
import { deck as reviewDeck } from "../modules/review/service.js";
import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import mediaRouter from "../routes/media.js";
import { awaitMediaRemovals } from "../services/media.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { buildAndEnqueueSnapshot, buildCandidate, warmHandwritingPages } from "../modules/website/publishing/snapshot.js";
import { noteSiteState } from "../modules/website/publishing/noteSiteState.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import { buildPublishPreview } from "../modules/website/publishing/preview.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import { serveHandwritingPages } from "../modules/website/publishing/handwritingPages.js";
import { siteCarries } from "../modules/website/publishing/drawingEmbeds.js";
import type { ActorCtx } from "../types.js";
import { joinDefaultSpace, publishDefaultSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { uploadOwner, uploadRecorded } from "./helpers/mediaRecords.js";

registerShippedModules();

// Counts the pictures actually drawn (every page's `draw`), to prove a name is found without drawing.
let drawn = 0;
vi.mock("@onden/markdown/ink", async (original) => {
  const real = await original<typeof import("@onden/markdown/ink")>();
  return { ...real, inkPages: (value: string) => real.inkPages(value).map((page) => ({ ...page, draw: () => { drawn += 1; return page.draw(); } })) };
});

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", null); await next(); });
app.route("/api/media", mediaRouter);

const ink = (id: string, y = 60): string => encodeInk({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: [{ id, color: "#15130d", size: 4, toolId: "pen", points: [[100, y], [300, y + 50], [500, y + 10]] }],
} satisfies InkDocument);

type SiteNode = { id: string; title: string; markdown: string; ink_pages?: string[] };
let actor: ActorCtx;
let spaceId = "";
async function note(title: string, markdown: string, opts: { published?: boolean; ink?: string; pdf?: boolean } = {}): Promise<string> {
  const id = (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
     VALUES ($1,'manual','content',$2,$3,$4,$5) RETURNING id`,
    [ws, title, `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}`, markdown, spaceId],
  )).rows[0]!.id;
  const attr = (key: string, value: string, type = "text") =>
    seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,$5)`, [ws, id, key, value, type]);
  // The space publishes; an unpublished note is one kept off (「不發布」).
  await attr("_published", opts.published ? "true" : "false", "bool");
  if (opts.ink) await attr("ink_data", opts.ink);
  if (opts.pdf) await attr("pdf_url", "/api/media/x.pdf");
  return id;
}
const served = async () => (await loadServedSite(ws)).payload.nodes as SiteNode[];
const mediaOf = (markdown: string) => [...markdown.matchAll(/^!\[\]\[ink-page-(\d+)\]\n\n\[ink-page-\1\]: \/api\/media\/([^\s#]+)#ink-page-\1$/gm)].map((m) => ({ n: Number(m[1]), file: m[2]! }));

// File level, not in a describe: every describe of this file shares the pool, and one that closed it would break the others
// that the shuffle runs after it.
afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("a published handwriting note draws its own pages (DB)", () => {
  let hand = "", plain = "", pdf = "", secret = "";

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Handwriting', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    await publishDefaultSpace(ws);
    const a = await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'Author','human') RETURNING id`, [ws]);
    actor = { id: a.rows[0]!.id, name: "Author", role: "admin", type: "human" };
    await joinDefaultSpace(ws, actor.id, "admin");
    spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
    hand = await note("Lecture sketch", "Notes in words.", { published: true, ink: ink("hand-stroke") });
    plain = await note("Plain", "just text", { published: true });
    // A PDF's own page stays text only, even with a page-shaped ink value.
    pdf = await note("Slides", "pdf text", { published: true, ink: ink("pdf-stroke"), pdf: true });
    secret = await note("Private sketch", "", { ink: ink("secret-stroke") });
  });
  afterAll(async () => {
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  it("the candidate names the pages and holds the pictures aside; the payload stays small", async () => {
    const c = await buildCandidate(ws, { title: "Site", actor: null });
    const nodes = c.payload.nodes as SiteNode[];
    const node = nodes.find((n) => n.id === hand)!;
    expect(node.ink_pages).toHaveLength(1);
    expect(node.ink_pages![0]).toMatch(/^\/api\/media\/ink-[0-9a-f]{64}\.svg$/);
    expect(JSON.stringify(c.payload)).not.toContain("<svg");
    expect([...c.handwritingPages.values()].map((p) => p.nodeId)).toEqual([hand]);
    expect([...c.handwritingPages.values()][0]!.render()).toContain(INK_PAPER_COLOR);
    // Not on notes without handwriting, a PDF's, or a private one's.
    for (const id of [plain, pdf]) expect(nodes.find((n) => n.id === id)!.ink_pages).toBeUndefined();
    expect(nodes.some((n) => n.id === secret)).toBe(false);
    expect(JSON.stringify(c.payload)).not.toContain("secret-stroke");
    expect([...c.handwritingPages.values()].map((p) => p.render()).join()).not.toContain("secret-stroke");
  });

  it("publish stores each page as the note's media; the page shows it after the text; a takedown stops it", async () => {
    await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
    const page = (await served()).find((n) => n.id === hand)!;
    expect(page.ink_pages).toBeUndefined();
    const [first, ...rest] = page.markdown.split("\n\n");
    expect(first).toBe("Notes in words.");
    const pages = mediaOf(page.markdown);
    expect(rest).toHaveLength(2); // the image, then its address
    expect(pages.map((p) => p.n)).toEqual([1]);
    expect((await served()).find((n) => n.id === pdf)!.markdown).toBe("pdf text");
    expect((await served()).find((n) => n.id === plain)!.markdown).toBe("just text");

    // The file is stored once, owned by the note, and an anonymous reader gets it.
    const file = pages[0]!.file;
    expect(readFileSync(join(MEDIA_DIR, file), "utf8")).toContain(INK_PAPER_COLOR);
    expect(await uploadOwner(file)).toBe(hand);
    const res = await app.request(`/api/media/${file}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toMatch(/^<svg /);

    // A second publish of the same drawing keeps the file; an edit gets a new one.
    await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
    expect(mediaOf((await served()).find((n) => n.id === hand)!.markdown)[0]!.file).toBe(file);

    // Taken down after the publish: the page and its picture go at once.
    await seedQ(`UPDATE node_attributes SET value = 'false' WHERE node_id = $1 AND key = '_published'`, [hand]);
    expect((await served()).some((n) => n.id === hand)).toBe(false);
    expect((await app.request(`/api/media/${file}`)).status).toBe(404);
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true); // republished later, it is the same file
    await seedQ(`UPDATE node_attributes SET value = 'true' WHERE node_id = $1 AND key = '_published'`, [hand]);
  });

  it("an edited drawing is a changed note in the preview, and the preview shows the pictures inline", async () => {
    await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
    await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'ink_data'`, [hand, ink("hand-stroke", 400)]);
    const preview = await buildPublishPreview(ws, { title: "Site", actor });
    expect(preview.diff.changed.map((n) => n.id)).toContain(hand);
    const shown = (preview.site.payload.nodes as SiteNode[]).find((n) => n.id === hand)!;
    // By address, like the published ones — never the picture inline (22 MB each for a large drawing).
    expect(shown.markdown).toMatch(/!\[\]\[ink-page-1\]\n\n\[ink-page-1\]: \/api\/media\/ink-[0-9a-f]{64}\.svg#ink-page-1/);
    expect(shown.markdown).not.toContain("data:");
    expect(shown.ink_pages).toBeUndefined();
    const file = mediaOf(shown.markdown)[0]!.file;
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
    // The owner's preview can open it; a reader outside the site cannot.
    expect((await app.request(`/api/media/${file}`)).status).toBe(404);
  });

  describe("drawing is the expensive part and happens once", () => {
    beforeEach(() => { drawn = 0; });

    it("buildCandidate, the Share menu state and a comparison draw nothing", async () => {
      await buildCandidate(ws, { title: "Site", actor: null });
      await buildCandidate(ws, { title: "Site", actor: null });
      await noteSiteState(ws, hand, actor);
      expect(drawn).toBe(0);
    });

    it("a preview draws a new drawing once; the preview again, and the publish after it, draw nothing", async () => {
      await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'ink_data'`, [hand, ink("hand-stroke", 700)]);
      await buildPublishPreview(ws, { title: "Site", actor });
      expect(drawn).toBe(1);
      await buildPublishPreview(ws, { title: "Site", actor });
      await warmHandwritingPages(ws, actor, { title: "Site" });
      await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
      expect(drawn).toBe(1);
    });

    it("the same drawing of another note, or a changed one, is another file", async () => {
      const a = (await buildCandidate(ws, { title: "Site", actor: null })).payload.nodes as SiteNode[];
      await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'ink_data'`, [hand, ink("hand-stroke", 710)]);
      const b = (await buildCandidate(ws, { title: "Site", actor: null })).payload.nodes as SiteNode[];
      expect(b.find((n) => n.id === hand)!.ink_pages).not.toEqual(a.find((n) => n.id === hand)!.ink_pages);
    });

    it("10 000 strokes: the name costs no drawing, one drawing stays under the size and time bound, and it is not drawn twice", async () => {
      const big = encodeInk({
        version: 1, erased: {}, page: { width: 1000 },
        strokes: Array.from({ length: 10_000 }, (_, i) => ({
          id: `b${i}`, color: "#15130d", size: 4, toolId: "pen",
          points: Array.from({ length: 12 }, (_, k): [number, number] => [(i * 7 + k * 9) % 900, (i * 3 + k * 5) % 1300]),
        })),
      } satisfies InkDocument);
      const bigNote = await note("Big sketch", "", { published: true, ink: big });
      const named = performance.now();
      const candidate = await buildCandidate(ws, { title: "Site", actor: null });
      const nameMs = performance.now() - named;
      expect(drawn).toBe(0);
      expect(nameMs).toBeLessThan(1500);
      const file = (candidate.payload.nodes as SiteNode[]).find((n) => n.id === bigNote)!.ink_pages![0]!.replace("/api/media/", "");
      const started = performance.now();
      await warmHandwritingPages(ws, actor, { title: "Site" });
      const drawMs = performance.now() - started;
      expect(drawn).toBeGreaterThanOrEqual(1);
      const bytes = readFileSync(join(MEDIA_DIR, file)).length;
      expect(bytes).toBeLessThan(40 * 1024 * 1024);
      expect(drawMs).toBeLessThan(30_000);
      drawn = 0;
      await warmHandwritingPages(ws, actor, { title: "Site" });
      await buildPublishPreview(ws, { title: "Site", actor });
      expect(drawn).toBe(0);
      await seedQ(`UPDATE node_attributes SET value = 'false' WHERE node_id = $1 AND key = '_published'`, [bigNote]);
    });
  });

  describe("pages a publish replaces, and a purged note's pages, are forgotten", () => {
    it("an edited drawing's old file goes with the publish that replaces it; the current one stays", async () => {
      await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
      const before = mediaOf((await served()).find((n) => n.id === hand)!.markdown)[0]!.file;
      await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'ink_data'`, [hand, ink("hand-stroke", 800)]);
      await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
      const after = mediaOf((await served()).find((n) => n.id === hand)!.markdown)[0]!.file;
      expect(after).not.toBe(before);
      await awaitMediaRemovals(); // the record goes just after the file
      expect(existsSync(join(MEDIA_DIR, before))).toBe(false);
      expect(await uploadRecorded(before)).toBe(false);
      expect(existsSync(join(MEDIA_DIR, after))).toBe(true);
      expect((await app.request(`/api/media/${after}`)).status).toBe(200);
    });

    it("purging the note removes its page files and their records, and nothing else's", async () => {
      const gone = await note("Gone sketch", "", { published: true, ink: ink("gone-stroke") });
      await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
      const file = mediaOf((await served()).find((n) => n.id === gone)!.markdown)[0]!.file;
      const keep = mediaOf((await served()).find((n) => n.id === hand)!.markdown)[0]!.file;
      expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
      await trashNode(actor, ws, gone);
      await purgeDeleted(actor, ws, gone, { expected: null });
      await awaitMediaRemovals(); // the record goes just after the file
      expect(existsSync(join(MEDIA_DIR, file))).toBe(false);
      expect(await uploadRecorded(file)).toBe(false);
      expect(JSON.stringify((await loadServedSite(ws)).payload)).not.toContain(file);
      expect(existsSync(join(MEDIA_DIR, keep))).toBe(true);
    });
  });
});

describe("serveHandwritingPages", () => {
  it("puts the pages after the text in order, numbered, and drops the field", () => {
    const nodes: SiteNode[] = [
      { id: "a", title: "A", markdown: "words\n", ink_pages: ["/api/media/1.svg", "/api/media/2.svg"] },
      { id: "b", title: "B", markdown: "", ink_pages: ["/api/media/3.svg"] },
      { id: "c", title: "C", markdown: "none" },
    ];
    serveHandwritingPages(nodes);
    expect(nodes[0]!.markdown).toBe("words\n\n![][ink-page-1]\n\n[ink-page-1]: /api/media/1.svg#ink-page-1\n\n![][ink-page-2]\n\n[ink-page-2]: /api/media/2.svg#ink-page-2");
    expect(nodes[1]!.markdown).toBe("![][ink-page-1]\n\n[ink-page-1]: /api/media/3.svg#ink-page-1");
    expect(nodes[2]!.markdown).toBe("none");
    expect(nodes.every((n) => !("ink_pages" in n))).toBe(true);
  });
});

// A note made by 「新增 › 筆記 › 手寫」 keeps its pages in a page list (@onden/markdown pagedNoteShape), with no `ink_data`: the
// site, its embeds and the review cards draw it all the same, and only it — a 「手寫」 tab beside a note's text stays private.
describe.skipIf(!isTestDb)("a note born as handwriting pages is drawn like the older notebook (DB)", () => {
  afterAll(async () => {
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  it("on its own page, in a whole and a quoted embed, and on its review card; a scratch tab beside text is not", async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Born', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    await publishDefaultSpace(ws);
    actor = { id: (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'Born','human') RETURNING id`, [ws])).rows[0]!.id, name: "Born", role: "admin", type: "human" };
    await joinDefaultSpace(ws, actor.id, "admin");
    spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;

    const paged = async (title: string, markdown: string, showContent: boolean, stroke: string, opts: { unmarked?: boolean; pdfAfter?: boolean } = {}) => {
      const id = await note(title, markdown, { published: true });
      // A saved feed article with no 「發布」 either way: not a page of the site, and may still lend its picture.
      if (opts.unmarked) {
        await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = '_published'`, [id]);
        await seedQ(`UPDATE content_nodes SET source_type = 'rss' WHERE id = $1`, [id]);
      }
      const blank = insertBlankPage({ version: 1, runs: [] }, "end")!.pages;
      // A PDF note with a blank page put in front of its PDF.
      const pages = opts.pdfAfter ? { ...blank, runs: [...blank.runs, { kind: "pdf" as const, id: "file1", file: "/api/media/x.pdf", from: 1, to: null }] } : blank;
      const shape = pagedNoteShape({ tabName: "手寫", pages, showContent });
      const key = pages.runs[0]!.id;
      const noteInk = encodeInk(noteDoc({ version: 1, carrier: true, order: [key], pages: { [key]: { ...blankPageRecord(key), doc: JSON.parse(ink(stroke)) } } })!);
      for (const a of [...shape.attributes, { key: "note_ink", value: noteInk }]) {
        await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,'text')`, [ws, id, a.key, a.value]);
      }
      // A note with text has no 「內容」 record until it is moved or hidden: the 「手寫」 tab added to it is just another tab.
      for (const { layout, ...config } of shape.tabs.filter((tab) => !showContent || tab.layout !== "content")) {
        await seedQ(`INSERT INTO function_refs (workspace_id, function_id, holder_node_id, instance, config) VALUES ($1,$2,$3,$4,$5)`, [ws, layout, id, randomUUID(), JSON.stringify(config)]);
      }
      await seedQ(`INSERT INTO function_refs (workspace_id, function_id, holder_node_id) VALUES ($1,'review',$2)`, [ws, id]);
      return { id, key };
    };
    const born = await paged("Born pages", "", false, "born-stroke");
    const scratch = await paged("Typed", "typed words", true, "scratch-stroke");
    // The scratch page of a note that is no page of the site, quoted by a published note.
    const draft = await paged("Draft", "words", true, "private-scratch-stroke", { unmarked: true });
    const front = await paged("Pdf front", "", false, "pdf-front-stroke", { pdfAfter: true });
    // A card on its board and no whiteboard record: the tab row shows the board first, so 「手寫」 is not what opens.
    const carded = await paged("Carded", "", false, "carded-stroke");
    await seedQ(`INSERT INTO node_positions (workspace_id, node_id, surface, x, y) VALUES ($1,$2,$3,1,1)`, [ws, born.id, carded.id]);
    // Nothing drawn, words in a text box and a picture laid on the page.
    const typed = await paged("Boxed", "", false, "gone");
    await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = 'note_ink'`, [typed.id]);
    const box = { id: "t", x: 60, y: 30, w: 300, text: "boxed words", size: 22, color: "#000000", align: "left", updated_at: "" };
    for (const [key, value] of [["page_text", { v: 1, pages: { [typed.key]: { boxes: [box] } } }], ["page_images", { v: 1, pages: { [typed.key]: { images: [{ id: "i", src: "/api/media/laid-on-page.png", x: 60, y: 40, w: 200, h: 100 }] } } }]] as const) {
      await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,'text')`, [ws, typed.id, key, JSON.stringify(value)]);
    }
    const quote = (title: string, key: string) => `![[${title}|ink=${key}@50,20,500,200]]`;
    const host = await note("Host", `![[Born pages]]\n\n${quote("Born pages", born.key)}\n\n![[Typed]]`, { published: true });
    const quoting = await note("Quoting", [quote("Typed", scratch.key), quote("Draft", draft.key), "![[Draft]]", quote("Pdf front", front.key), "![[Pdf front]]", quote("Carded", carded.key), "![[Carded]]"].join("\n\n"), { published: true });
    const boxed = await note("Boxed host", quote("Boxed", typed.key), { published: true });

    await buildAndEnqueueSnapshot(ws, { id: actor.id, type: "human" }, { title: "Site", expectedHash: undefined });
    const nodes = await served();
    expect(mediaOf(nodes.find((n) => n.id === born.id)!.markdown)).toHaveLength(1);
    const embeds = nodes.find((n) => n.id === host)!.markdown;
    expect([...embeds.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1]!, "base64").toString()))
      .toEqual([expect.stringContaining("<path"), expect.stringContaining("<path")]);
    expect(embeds).toContain("[[Typed]]");
    expect(nodes.find((n) => n.id === scratch.id)!.markdown).toBe("typed words");
    // None of the draft's or the PDF note's pages is drawn, by a quoted area or whole, and no page of theirs is published.
    expect(nodes.find((n) => n.id === quoting)!.markdown).not.toContain("data:image");
    expect(nodes.find((n) => n.id === front.id)!.markdown).toBe("");
    expect(nodes.find((n) => n.id === carded.id)!.markdown).toBe("");
    // The quoted text box is drawn; the picture laid on the page is not, and its file is not named by the site.
    const words = [...nodes.find((n) => n.id === boxed)!.markdown.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1]!, "base64").toString());
    expect(words).toEqual([expect.stringContaining("boxed words")]);
    expect(words[0]).not.toContain("<image");
    expect(JSON.stringify((await loadServedSite(ws)).payload)).not.toContain("laid-on-page");

    // Whether the site takes a note along: its own page, or embedded in one.
    expect(await siteCarries(ws, born.id)).toBe(true);
    expect(await siteCarries(ws, draft.id)).toBe(true); // not a page, but a published note quotes it
    const alone = await paged("Alone", "words", true, "alone-stroke", { unmarked: true });
    expect(await siteCarries(ws, alone.id)).toBe(false);

    const cards = await reviewDeck(actor);
    expect(inkToSvg(cards.find((c) => c.node_id === born.id)!.ink_data)).toContain("<path");
    expect(cards.find((c) => c.node_id === scratch.id)!.ink_data).toBeNull();
  });
});
