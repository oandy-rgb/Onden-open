// The text inside a quoted area of a PDF page, on the published site (modules/website/publishing/drawingEmbeds.ts): carried beside the
// quoting note like an embedded picture, with the PDF note it is read from, so the same rules apply at every serve. 「不發布」 on the PDF
// note (or the trash) takes the words off at once and they stay off until the next publish; a permanent delete drops them from the
// stored snapshot; nothing in the served site says which note they came from.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { encodeInk, type InkDocument } from "@onden/markdown/ink";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { buildCandidate } from "../modules/website/publishing/snapshot.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import { recordTakedowns } from "../modules/website/publishing/takenDown.js";
import { serveDrawingEmbeds } from "../modules/website/publishing/drawingEmbeds.js";
import { withoutNodes } from "../services/purgedContent.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, publishDefaultSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { moveToSpace } from "../services/spaces.js";

registerShippedModules(); // the website module's hooks, as the app runs them on a move

/** Pen strokes on the PDF's first page, inside the quoted area (`r1:1@90,280,620,80`), in the page book's own format (`morePages`,
 *  one sheet per page key), so the site really draws them. */
const PEN = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [], morePages: { version: 1, order: ["r1:1"], pages: {
  "r1:1": { key: "r1:1", background: { kind: "blank" }, size: { width: 1000, height: 1400 },
    doc: { version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "s1", color: "#1e1e1e", size: 4, toolId: "pen", points: [[120, 300], [300, 320]] }] } },
} } } as unknown as InkDocument);

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

let WS = "";
let stamp = "";
let owner: ActorCtx;
const WORDS = "Photosynthesis turns light into sugar";
const LINE = `> 引用內容：${WORDS}`;

async function attr(id: string, key: string, value: string, type = "text") {
  await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1, $2, $3, $4, $5)`, [WS, id, key, value, type]);
}
async function note(title: string, markdown: string): Promise<string> {
  const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${stamp}`;
  return (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
     VALUES ($1,'manual','content',$2,$3,$4, (SELECT id FROM spaces WHERE workspace_id = $1 AND is_default)) RETURNING id`,
    [WS, title, slug, markdown],
  )).rows[0]!.id;
}
async function publish() {
  const c = await buildCandidate(WS, { title: "Site", actor: owner });
  await q(`INSERT INTO publish_snapshots (workspace_id, title, home_node_id, event_cursor, payload, artifact_ref) VALUES ($1,$2,$3,$4,$5,'/site/')`,
    [WS, c.title, c.homeNodeId, c.eventCursor, c.payload]);
  return c;
}
type SiteNode = { id: string; markdown: string };
const servedOf = async (id: string) => (((await loadServedSite(WS)).payload.nodes as SiteNode[]).find((n) => n.id === id)?.markdown ?? "");

describe.skipIf(!isTestDb)("the text of a quoted area of a PDF page on the published site (DB)", () => {
  let pdf = "", quoter = "";
  beforeEach(async () => {
    stamp = randomUUID().slice(0, 8);
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Quotes', $1) RETURNING id::text`, [`quotes-${stamp}`])).rows[0]!.id;
    await publishDefaultSpace(WS);
    owner = await persistActor(WS, { id: "", name: `Quote owner ${stamp}`, role: "admin", type: "human" });
    pdf = await note(`Scan ${stamp}`, "");
    await attr(pdf, "note_pages", JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/scan.pdf", from: 1, to: null }] }));
    await attr(pdf, "pdf_lines", JSON.stringify({ "r1:1": { source: "ocr", lines: [{ text: WORDS, box: [100, 300, 600, 40] }] } }));
    quoter = await note(`Quoting ${stamp}`, `Mine.\n\n![[Scan ${stamp}|ink=r1:1@90,280,620,80]]\n`);
  });

  it("is served after the embed, carried with its source note, never as a source id on the site", async () => {
    const c = await publish();
    const carried = (c.payload.nodes as Array<{ id: string; markdown: string; quotes?: Array<{ source_node_id: string; text: string }> }>).find((n) => n.id === quoter)!;
    expect(carried.quotes).toEqual([{ key: "q1", source_node_id: pdf, text: WORDS }]);
    expect(carried.markdown).not.toContain(WORDS);
    expect(await servedOf(quoter)).toContain(LINE);
    expect(JSON.stringify((await loadServedSite(WS)).payload)).not.toContain('"quotes"');
  });

  it("「不發布」 on the PDF note takes the words off at once, and they stay off until the next publish", async () => {
    await publish();
    await attr(pdf, "_published", "false", "bool");
    await recordTakedowns(WS); // what the attribute hook does in the same transaction (website module)
    expect(await servedOf(quoter)).not.toContain(WORDS);
    expect(JSON.stringify((await loadServedSite(WS)).payload)).not.toContain(WORDS);
    // 「放回網站」: the words wait for the next publish, as a taken-down page and picture do.
    await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = '_published'`, [pdf]);
    await recordTakedowns(WS);
    expect(await servedOf(quoter)).not.toContain(WORDS);
    await publish();
    expect(await servedOf(quoter)).toContain(LINE);
  });

  it("a trashed PDF note's words are off the served site at once", async () => {
    await publish();
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [pdf]);
    expect(await servedOf(quoter)).not.toContain(WORDS);
  });

  it("a permanent delete of the PDF note drops its words from the stored snapshot", async () => {
    const c = await publish();
    const left = withoutNodes(c.payload, new Set([pdf]));
    expect(JSON.stringify(left)).not.toContain(WORDS);
    const nodes = JSON.parse(JSON.stringify(left.nodes)) as Array<{ id: string; markdown: string }>;
    serveDrawingEmbeds(nodes, () => true, { privateText: "（未公開）", drawingAlt: "手繪圖" });
    expect(nodes.find((n) => n.id === quoter)!.markdown).not.toContain("onden-quote");
  });

  it("a note embedding a PDF area before a handwriting drawing keeps both the quote and the drawing", async () => {
    const stroke = { id: "s1", color: "#1e1e1e", size: 4, toolId: "pen", points: [[20, 20], [120, 80]] as Array<[number, number]> };
    const ink = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [stroke] } satisfies InkDocument);
    const drawingTitle = `Sketch ${stamp}`;
    const drawing = await note(drawingTitle, "");
    await attr(drawing, "ink_data", ink);
    const both = await note(`Both ${stamp}`, `![[Scan ${stamp}|ink=r1:1@90,280,620,80]]\n\n![[${drawingTitle}]]`);
    await publish();
    const served = await servedOf(both);
    expect(served).toContain(LINE);
    expect(served).toContain("data:image/svg+xml;base64,");
    expect(served).not.toContain("（未公開）");
  });

  it("moving the PDF to the owner's personal space or an unpublished shared space takes the words off at once", async () => {
    const defaultSpace = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
    const personal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND kind = 'personal' AND owner_actor_id = $2`, [WS, owner.id])).rows[0]!.id;
    const unpublishedShared = await makeSpace(WS, `Private shared ${stamp}`, [{ id: owner.id, permission: "edit" }]);

    // Move to owner's personal space (excluded from site pages even though owner owns it).
    await publish();
    expect(await servedOf(quoter)).toContain(LINE);
    await seedQ(`UPDATE content_nodes SET space_id = $1 WHERE id = $2`, [personal, pdf]);
    await recordTakedowns(WS);
    expect(await servedOf(quoter)).not.toContain(WORDS);
    // Moving back waits for the next publish (taken_down).
    await seedQ(`UPDATE content_nodes SET space_id = $1 WHERE id = $2`, [defaultSpace, pdf]);
    expect(await servedOf(quoter)).not.toContain(WORDS);

    // Republish, then move to an unpublished shared space.
    await publish();
    expect(await servedOf(quoter)).toContain(LINE);
    await seedQ(`UPDATE content_nodes SET space_id = $1 WHERE id = $2`, [unpublishedShared, pdf]);
    await recordTakedowns(WS);
    expect(await servedOf(quoter)).not.toContain(WORDS);
  });
  // Both kinds of mark are written over the text as written: each embed's output stands where that embed was, in either order.
  for (const pdfFirst of [true, false]) {
    it(`a PDF area and a drawing in one note each land on their own embed (${pdfFirst ? "PDF first" : "drawing first"})`, async () => {
      const stroke = { id: "s1", color: "#1e1e1e", size: 4, toolId: "pen", points: [[20, 20], [120, 80]] as Array<[number, number]> };
      const drawing = await note(`Draw ${stamp}`, "");
      await attr(drawing, "ink_data", encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [stroke] } satisfies InkDocument));
      const area = `![[Scan ${stamp}|ink=r1:1@90,280,620,80]]`, picture = `![[Draw ${stamp}]]`;
      const both = await note(`Order ${stamp}`, pdfFirst ? `A ${area} B ${picture} C` : `A ${picture} B ${area} C`);
      await publish();
      const served = await servedOf(both);
      expect(served).not.toMatch(/onden-(picture|quote):|（未公開）/);
      const [a, b, c, line, image] = ["A ", " B ", " C", LINE, "](data:image/svg+xml;base64,"].map((s) => served.indexOf(s));
      expect(Math.min(a, b, c, line, image)).toBeGreaterThanOrEqual(0);
      const [first, second] = pdfFirst ? [line, image] : [image, line];
      expect(a < first && first < b && b < second && second < c).toBe(true);
    });
  }
  // Read only from a PDF that is itself a page of the site: one in a personal space (the owner's own or another member's) lends no
  // words, not even into the stored snapshot (the serve-time check alone would hide them but still keep a copy).
  for (const whose of ["the site owner's", "another member's"] as const) {
    it(`a PDF note in ${whose} personal space lends no words, not even into the stored snapshot`, async () => {
      const actor = whose === "the site owner's" ? owner : await persistActor(WS, { id: "", name: `Member ${stamp}`, role: "editor", type: "human" });
      await attr(pdf, "ink_data", PEN); // written on: in the owner's own space it may lend its strokes as a picture, but never its words
      await putInSpace(pdf, (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND kind = 'personal' AND owner_actor_id = $2`, [WS, actor.id])).rows[0]!.id);
      const c = await publish();
      expect(JSON.stringify(c.payload)).not.toContain(WORDS);
      expect((c.payload.nodes as Array<{ id: string; quotes?: unknown }>).find((n) => n.id === quoter)!.quotes).toBeUndefined();
      expect(await servedOf(quoter)).not.toContain(WORDS);
    });
  }

  it("the app's move (moveToSpace, with the website hooks) away and back: the words leave at once and return only with the next publish", async () => {
    const home = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [WS])).rows[0]!.id;
    const personal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND kind = 'personal' AND owner_actor_id = $2`, [WS, owner.id])).rows[0]!.id;
    await publish();
    expect(await servedOf(quoter)).toContain(LINE);
    await moveToSpace(owner, WS, pdf, personal, null);
    expect(await servedOf(quoter)).not.toContain(WORDS);
    await moveToSpace(owner, WS, pdf, home, null);
    expect(await servedOf(quoter)).not.toContain(WORDS);
    await publish();
    expect(await servedOf(quoter)).toContain(LINE);
  });
  it("a PDF someone wrote on keeps its words on the site, after the picture of its strokes", async () => {
    await attr(pdf, "ink_data", PEN);
    const c = await publish();
    const carried = (c.payload.nodes as Array<{ id: string; quotes?: Array<{ source_node_id: string; text: string }> }>).find((n) => n.id === quoter)!;
    expect(carried.quotes).toEqual([{ key: "q1", source_node_id: pdf, text: WORDS }]);
    const served = await servedOf(quoter);
    const picture = served.indexOf("](data:image/svg+xml;base64,"), line = served.indexOf(LINE);
    expect(picture).toBeGreaterThanOrEqual(0); // the strokes are drawn…
    expect(line).toBeGreaterThan(picture); // …and the words follow them
  });

  it("two areas of the PDF in one note each carry their own words, in order", async () => {
    const OTHER = "Chlorophyll absorbs red and blue";
    await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'pdf_lines'`, [pdf, JSON.stringify({
      "r1:1": { source: "ocr", lines: [{ text: WORDS, box: [100, 300, 600, 40] }, { text: OTHER, box: [100, 700, 600, 40] }] },
    })]);
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`,
      [quoter, `A ![[Scan ${stamp}|ink=r1:1@90,680,620,80]] B ![[Scan ${stamp}|ink=r1:1@90,280,620,80]] C`]);
    const c = await publish();
    expect((c.payload.nodes as Array<{ id: string; quotes?: unknown }>).find((n) => n.id === quoter)!.quotes).toEqual([
      { key: "q1", source_node_id: pdf, text: OTHER }, { key: "q2", source_node_id: pdf, text: WORDS },
    ]);
    const served = await servedOf(quoter);
    const [a, first, b, second, c2] = ["A ", `> 引用內容：${OTHER}`, " B ", LINE, " C"].map((x) => served.indexOf(x));
    expect(a < first && first < b && b < second && second < c2).toBe(true);
  });
});
