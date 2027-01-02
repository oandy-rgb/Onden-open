// What a Markdown export does with what a note keeps beside its text (services/exportFates.ts): every kind the table says is
// drawn, copied or listed is made here and looked for in the archive.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getWorkspaceId } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";
import { seedViewElements } from "./helpers/seedView.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { apiOnError } from "../httpError.js";
import exportRouter from "../routes/export.js";
import reviewRouter from "../modules/review/routes.js";
import nodesRouter from "../routes/nodes.js";
import { createNote } from "../services/noteCreate.js";
import { storeMedia } from "../services/media.js";
import { blankPageRecord, encodeInk, noteDoc, notePages, type InkDocument } from "@onden/markdown/ink";
import { encodePageText, emptyPageText } from "@onden/markdown/page-text";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { zipEntries } from "./helpers/zipEntries.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const doc = (x: number): InkDocument => ({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: [{ id: "s1", color: "#d33", size: 4, toolId: "pen", points: [[x, 40], [x + 60, 90], [x + 120, 60], [x + 180, 140]] }],
});
const boxesOn = (byPage: Record<string, string>) => {
  const texts = emptyPageText();
  for (const [pageKey, text] of Object.entries(byPage)) {
    texts.pages[pageKey] = { boxes: [{ id: "t1", x: 100, y: 200, w: 300, text, size: 22, color: "#222", align: "left", updated_at: "2026-01-01T00:00:00Z" }] };
  }
  return encodePageText(texts);
};
const boxes = (pageKey: string, text: string) => boxesOn({ [pageKey]: text });

describe.skipIf(!isTestDatabase())("a Markdown export carries, or names, everything a note keeps beside its text", () => {
  let ws = "";
  let actor: ActorCtx;
  let files: Map<string, Buffer>;
  const ids: Record<string, string> = {};
  let image = "";
  const extraImages: string[] = [];
  let pdf = "";
  const md = (title: string) => files.get(`${title}.md`)!.toString("utf8");
  const pictures = (title: string) => [...files].filter(([p]) => p.startsWith(`attachments/ink-${ids[title]!.slice(0, 8)}-`)).map(([, d]) => d.toString("utf8")).join("\n");
  const report = () => files.get("未匯出的內容.txt")?.toString("utf8") ?? "";

  beforeAll(async () => {
    ownWorkspace = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('export fates', $1) RETURNING id::text`, [`fates-${randomUUID()}`])).rows[0]!.id;
    ws = await getWorkspaceId();
    actor = await persistActor(ws, { id: "", name: "Fates", type: "human", role: "admin" });
    await setWorkspaceOwner(ws, actor.id);
    const make = async (name: string, markdown = `${name} body\n`) => {
      ids[name] = String((await createNote({ actor, workspaceId: ws, title: name, markdown, parentId: null, event: { uiContext: "test.fates" } })).node.id);
    };
    const attr = (name: string, key: string, value: string) => seedQ(
      `INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1, $2, $3, $4, 'text', 'ui')`, [ws, ids[name], key, value]);
    const media = async (bytes: Buffer, ext: string) => {
      const stored = await storeMedia(bytes, ext, { actor, workspaceId: ws, origin: "upload" });
      if (!stored.ok) throw new Error(`media: ${stored.reason}`);
      return stored.filename;
    };
    image = await media(await sharp({ create: { width: 5, height: 5, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer(), ".png");
    pdf = await media(Buffer.from("%PDF-1.4\n%fates\n%%EOF\n"), ".pdf");

    await make("TextOnly");
    await attr("TextOnly", "ink_data", encodeInk({ ...doc(0), strokes: [] }));
    await attr("TextOnly", "page_text", boxes("page", "只有文字框"));
    await make("StrokesAndText");
    await attr("StrokesAndText", "ink_data", encodeInk(doc(100)));
    await attr("StrokesAndText", "page_text", boxes("page", "筆畫旁的字"));
    await make("PageImage");
    await attr("PageImage", "ink_data", encodeInk(doc(100)));
    await attr("PageImage", "page_images", JSON.stringify({ v: 1, pages: { page: { images: [{ id: "i1", x: 1, y: 1, w: 100, h: 100, src: `/api/media/${image}`, alt: "shot", updated_at: "" }] } } }));
    // A handwriting page of two pages whose 「手寫」 tab (a PDF list) was taken away.
    await make("TabGone");
    const notebook = notePages(doc(100));
    notebook.pages.more = { ...blankPageRecord("more"), doc: doc(200) };
    for (const color of [7, 8, 9]) extraImages.push(await media(await sharp({ create: { width: 5, height: 5, channels: 3, background: { r: color, g: 2, b: 3 } } }).png().toBuffer(), ".png"));
    const picture = (file: string) => ({ images: [{ id: "i1", x: 1, y: 1, w: 100, h: 100, src: `/api/media/${file}`, alt: "shot", updated_at: "" }] });
    await attr("TabGone", "ink_data", encodeInk(noteDoc(notebook)!));
    await attr("TabGone", "page_text", boxesOn({ page: "內容第一頁的字", more: "內容第二頁的字", tabpage: "分頁裡的字" }));
    await attr("TabGone", "page_images", JSON.stringify({ v: 1, pages: { page: picture(extraImages[0]!), more: picture(extraImages[1]!), tabpage: picture(extraImages[2]!) } }));
    await attr("TabGone", "note_pages", JSON.stringify({ version: 1, runs: [{ id: "tabpage", kind: "pdf", file: `/api/media/${pdf}`, from: 1, to: null }] }));
    await make("PageList");
    await attr("PageList", "note_pages", JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: `/api/media/${pdf}`, from: 1, to: null }] }));
    await seedViewElements(ids.PageList!, [{ id: "v1", layout: "handwriting", name: "pages" }]);
    // A PDF note saved before drawings had page units: its strokes are only in the older per-page fields.
    await make("OldPdf");
    await attr("OldPdf", "pdf_url", `/api/media/${pdf}`);
    await attr("OldPdf", "ink_data", JSON.stringify({ version: 1, pages: { 2: doc(50) }, annotations: [] }));
    // The app's own marks on a note: made by 「開今天的課堂筆記」, and the time a task was ticked off (no date of its own).
    await make("ClassNote");
    await attr("ClassNote", "_class_note", "x@1@2026-12-21");
    await make("TickedHost", "- [ ] read {task}\n");
    const ticked = (await seedQ<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1`, [ids.TickedHost])).rows[0]!.id;
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1, $2, '_task_done_at', '2026-12-20T10:00:00.000Z', 'text', 'ui')`, [ws, ticked]);
    await make("Highlighted");
    await attr("Highlighted", "pdf_url", `/api/media/${pdf}`);
    await attr("Highlighted", "ink_data", JSON.stringify({ version: 1, pages: {}, annotations: [{ id: "h1", type: "text", page: 1, text: "marked", color: "#ff0", rects: [] }] }));
    await make("Marked");
    await attr("Marked", "_pinned", "true");
    await attr("Marked", "_color", "#ff0000");
    await attr("Marked", "_schedule", "1@09:00-10:00");
    await make("TaskHost", "- [ ] buy milk {task}\n");
    const task = (await seedQ<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1`, [ids.TaskHost])).rows[0]!.id;
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type, source) VALUES ($1, $2, '_task_deadline', '2026-12-31', 'text', 'ui')`, [ws, task]);

    // Cards graded the way the app grades them: a note, a paragraph of another note; a third card never graded.
    await make("CardNote");
    await make("CardParagraph", "二分搜尋 {review}\n");
    await make("CardNew");
    const hono = new Hono<{ Variables: { actor: ActorCtx } }>();
    hono.onError(apiOnError);
    hono.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    hono.route("/api/export", exportRouter);
    hono.route("/api/review", reviewRouter);
    hono.route("/api/nodes", nodesRouter);
    const send = async (url: string, method: string, body: unknown = {}) =>
      expect((await hono.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status).toBe(200);
    for (const name of ["CardNote", "CardNew"]) await send(`/api/review/cards/${ids[name]}`, "PUT");
    const block = (await seedQ<{ id: string }>(`SELECT id::text FROM block_nodes WHERE note_id = $1`, [ids.CardParagraph])).rows[0]!.id;
    for (const url of [`/api/review/${ids.CardNote}/grade`, `/api/review/blocks/${block}/grade`]) await send(url, "POST", { rating: 3 });
    // The paragraph's card is retired (the word taken out, the paragraph hidden): its progress is still there and still not exported.
    expect((await hono.request(`/api/nodes/${ids.CardParagraph}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown: "二分搜尋\n" }) })).status).toBe(200);
    const res = await hono.request("/api/export/markdown.zip");
    expect(res.status).toBe(200);
    files = zipEntries(Buffer.from(await res.arrayBuffer()));
  });

  it("a page that holds only a text box is drawn", () => expect(pictures("TextOnly")).toContain("只有文字框"));
  it("a text box beside strokes is drawn with them", () => {
    expect(pictures("StrokesAndText")).toContain("筆畫旁的字");
    expect(pictures("StrokesAndText")).toContain("<path d=");
  });
  it("a picture on a page is copied and linked", () => {
    expect(files.has(`attachments/${image}`)).toBe(true);
    expect(md("PageImage")).toContain(`![shot](./attachments/${image})`);
  });
  it("a handwriting page keeps its own text boxes and pictures when the 手寫 tab is away", () => {
    expect(pictures("TabGone")).toContain("內容第一頁的字");
    expect(pictures("TabGone")).toContain("內容第二頁的字");
    for (const file of extraImages.slice(0, 2)) expect(md("TabGone")).toContain(`](./attachments/${file})`);
  });
  it("what only the tab that is away holds stays out", () => {
    expect(pictures("TabGone")).not.toContain("分頁裡的字");
    expect(md("TabGone")).not.toContain(extraImages[2]);
    expect(md("TabGone")).not.toContain(pdf);
  });
  it("the PDF files of a note's page list are copied and linked", () => {
    expect(md("PageList")).toContain(`](./attachments/${pdf})`);
  });
  it("a PDF drawing from before page units is drawn", () => expect(pictures("OldPdf")).toContain("<path d="));
  it("what is left out is named", () => {
    expect(report()).toContain("筆記內任務的日期、時間、提醒與重複（以及排了好幾段時間的任務）：1 個任務");
    expect(report()).toContain("PDF 上的文字或區塊劃線：1 篇");
    expect(report()).toContain("釘選與顏色：1 篇");
    expect(report()).toContain("每週上課時段：1 篇");
    expect(report()).toContain("複習進度：2 篇");
  });
});
