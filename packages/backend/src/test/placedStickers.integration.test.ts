// A sticker placed on a handwriting page (page_stickers, @onden/markdown placedSticker) is carried by what leaves the app: the Markdown export's
// pictures, the published page, and the sticker list names a picture's file so it can be placed again.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { encodeInk, inkPages, placedStickersUnder, type StickerArt } from "@onden/markdown/ink";
import { decodePageImages, encodePageImages } from "@onden/markdown/page-images";
import { getWorkspaceId } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
import { noteInkFiles } from "../services/exportInk.js";
import { stickerPictureHref } from "../services/stickerPictures.js";
import { prepareHandwritingPages } from "../modules/website/publishing/handwritingPages.js";
import { mediaFiles } from "../services/mediaFiles.js";

const art: StickerArt = {
  v: 1, box: { w: 100, h: 50 }, ink: { strokes: [{ id: "s1", toolId: "pen", color: "#c00000", size: 4, points: [[0, 0], [100, 50]] }], shapes: [] }, texts: [],
  images: [{ x: 0, y: 0, w: 10, h: 10, src: "/api/media/sticker-pic.png", alt: "" }],
};
const stuck = encodePageImages({ v: 1, pages: { page: { images: [{ id: "k", x: 200, y: 100, w: 200, h: 100, rot: 90, src: "", alt: "貓", updated_at: "", art }] } } });
const noStrokes = encodeInk({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });

describe("a placed sticker in an export", () => {
  const note = { id: randomUUID(), node_type: "content", collection_views: null };
  const attributes = [{ key: "ink_data", value: noStrokes }, { key: "page_stickers", value: stuck }];

  it("is drawn on the page, turned, with no strokes on that page", () => {
    const [file] = noteInkFiles(note, attributes, new Set());
    expect(file!.svg).toContain("rotate(90.0 300.0 150.0)");
    expect(file!.svg).toContain("#c00000");
    expect(file!.svg).not.toContain("/api/media/");
  });

  it("goes with the 手寫 tab's pages when the note has no content drawing", () => {
    const tab = { ...note, collection_views: [{ id: "v", layout: "handwriting" }] };
    const files = noteInkFiles(tab, [{ key: "note_ink", value: noStrokes }, { key: "page_stickers", value: stuck }], new Set());
    expect(files).toHaveLength(1);
  });

  it("is drawn on a listed page that holds nothing else, and with the page before it that has strokes", () => {
    const tab = { ...note, collection_views: [{ id: "v", layout: "handwriting" }] };
    const pages = JSON.stringify({ version: 1, runs: [{ id: "first", kind: "blank" }, { id: "second", kind: "blank" }] });
    const onSecond = stuck.replace('"page":{', '"second":{');
    const written = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: art.ink.strokes });
    // Only a sticker, nothing ever drawn: `note_ink` does not exist, with or without a list of pages.
    expect(noteInkFiles(tab, [{ key: "note_pages", value: pages }, { key: "page_stickers", value: onSecond }], new Set())).toHaveLength(1);
    expect(noteInkFiles(tab, [{ key: "page_stickers", value: stuck }], new Set())).toHaveLength(1);
    // The strokes of the page no list names are still there beside the listed page with the sticker.
    const files = noteInkFiles(tab, [{ key: "note_ink", value: written }, { key: "note_pages", value: pages }, { key: "page_stickers", value: onSecond }], new Set());
    expect(files).toHaveLength(2);
    expect(files[0]!.svg).toContain("rotate(90.0 300.0 150.0)");
    expect(files[1]!.svg).toContain("#c00000");
  });

  it("takes in the picture inside it only when the file may be read", async () => {
    await mediaFiles().write("sticker-pic.png", Buffer.from("png-bytes"));
    const allowed = await stickerPictureHref([stuck], async () => true);
    expect(allowed("/api/media/sticker-pic.png")).toBe(`data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}`);
    expect(noteInkFiles(note, attributes, new Set(), allowed)[0]!.svg).toContain("data:image/png;base64,");
    expect((await stickerPictureHref([stuck], async () => false))("/api/media/sticker-pic.png")).toBeNull();
  });
});

describe("a placed sticker with a white edge in an export", () => {
  const sharpPng = async () => sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 10, height: 10, channels: 4, background: "#f00" } }, left: 15, top: 15 }]).png().toBuffer();
  const picture: StickerArt = { v: 1, box: { w: 200, h: 200 }, ink: { strokes: [], shapes: [] }, texts: [], images: [{ x: 0, y: 0, w: 200, h: 200, src: "/api/media/clear-pic.png", alt: "" }] };
  const value = (fx?: unknown) => encodePageImages({ v: 1, pages: { page: { images: [{ id: "k", x: 100, y: 100, w: 200, h: 200, src: "", alt: "", updated_at: "", art: picture, ...(fx ? { fx } : {}) }] } } });
  const note = { id: randomUUID(), node_type: "content", collection_views: null };
  const draw = (stored: string, href: Awaited<ReturnType<typeof stickerPictureHref>>) =>
    noteInkFiles(note, [{ key: "ink_data", value: noStrokes }, { key: "page_stickers", value: stored }], new Set(), href)[0]!.svg;
  const edgeWidth = (svg: string) => {
    const xs = [...svg.match(/<path d="(M[^"]+Z)" fill="#fff"/)![1]!.matchAll(/[ML]([\d.-]+) /g)].map((m) => Number(m[1]));
    return Math.max(...xs) - Math.min(...xs);
  };

  it("follows the picture's opaque pixels, not its rectangle", async () => {
    await mediaFiles().write("clear-pic.png", await sharpPng());
    const stored = value({ edge: "white" });
    const width = edgeWidth(draw(stored, await stickerPictureHref([stored], async () => true)));
    // The opaque middle is 50 of the sticker's 200; the edge adds its own width on both sides.
    expect(width).toBeGreaterThan(60);
    expect(width).toBeLessThan(85);
    expect(draw(value(), await stickerPictureHref([value()], async () => true))).not.toContain('fill="#fff" stroke="#000"');
  });
});

describe.skipIf(!isTestDatabase())("a placed sticker on the published page", () => {
  let id = "";
  beforeAll(async () => {
    ws = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('stickers', $1) RETURNING id::text`, [`k-${randomUUID()}`])).rows[0]!.id;
    expect(await getWorkspaceId()).toBe(ws);
    id = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','h',$2,'') RETURNING id::text`,
      [ws, randomUUID()])).rows[0]!.id;
    for (const [key, value] of [["ink_data", noStrokes], ["page_stickers", stuck]]) {
      await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,'text')`, [ws, id, key, value]);
    }
  });

  it("is part of the page and of its file's name", async () => {
    const nodes = [{ id }] as Array<{ id: string; ink_pages?: string[] }>;
    const files = await prepareHandwritingPages(ws, nodes);
    expect(nodes[0]!.ink_pages).toHaveLength(1);
    const [[name, page]] = [...files];
    expect(page.render()).toContain("#c00000");
    await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'page_stickers'`, [id, stuck.replace('"rot":90', '"rot":180')]);
    const [[moved]] = [...await prepareHandwritingPages(ws, [{ id }])];
    expect(moved).not.toBe(name);
    // The drawing alone would have had no page here.
    expect(inkPages(noStrokes, {}, placedStickersUnder(null))).toHaveLength(0);
    expect(decodePageImages(stuck).pages.page!.images).toHaveLength(1);
  });
});
