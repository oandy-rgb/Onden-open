// Placing a sticker (lib/ink/stickerPlace.ts, lib/stickerPanelModel.ts, lib/stickerRecent.ts): the size it is placed at, what a surface can take, the
// panel's tabs and search, and the 「最近用過」 list. Pure functions: no screen.
import { describe, expect, it } from "vitest";
import type { Sticker } from "@onden/contract";
import { decodeSticker } from "@onden/markdown/ink";
import { stickerFitScale, stickerPlaceability, stickerPlacement } from "../lib/ink";
import { defaultStickerTab, parseRecentStickers, searchStickers, stickersOfTab, stickerTabs, withRecentSticker } from "../lib/stickerPanelModel";

const stroke = (id: string, x: number, size = 4) => ({ id, points: [[x, 0], [x + 100, 50]] as Array<[number, number]>, color: "#15130d", size, toolId: "pen" });
const content = (over: Record<string, unknown> = {}) => ({ v: 1, box: { w: 200, h: 100 }, ink: { strokes: [stroke("s1", 0)], shapes: [] }, texts: [], images: [], ...over });
const sticker = (id: string, over: Partial<Sticker> = {}): Sticker => ({
  id, name: id, set_name: "", content: content() as Sticker["content"], source: "drawn", author: "", licence: "", favourite: false, deleted_at: null, created_at: "2026-12-06T00:00:00Z", ...over,
});

describe("how big a sticker is placed", () => {
  it("keeps its own size when it is at most 80% of the visible width", () => {
    expect(stickerFitScale({ w: 640 }, 800)).toBe(1);
    expect(stickerFitScale({ w: 100 }, 800)).toBe(1);
  });
  it("shrinks to 80% of the visible width when it is wider", () => {
    expect(stickerFitScale({ w: 1000 }, 800)).toBeCloseTo(0.64);
  });
  it("scales points, line weight and text boxes together; a text box takes the closest of the three sizes", () => {
    const placed = stickerPlacement(content({ box: { w: 1000, h: 100 }, texts: [{ x: 500, y: 0, w: 200, text: "貓", size: 32, color: "#1f1f1f", align: "left" }] }), 800)!;
    expect(placed.scale).toBeCloseTo(0.64);
    expect(placed.ink!.strokes[0]!.points[1]).toEqual([64, 32]);
    expect(placed.ink!.strokes[0]!.size).toBeCloseTo(4 * 0.64);
    expect(placed.layers!.texts[0]).toMatchObject({ x: 320, w: 128, size: 22 });
  });
  it("leaves the stored content as it was", () => {
    const stored = content({ box: { w: 1000, h: 100 } });
    const before = JSON.stringify(stored);
    stickerPlacement(stored, 800);
    expect(JSON.stringify(stored)).toBe(before);
  });
  it("leaves pictures out and says how many", () => {
    const hash = "a".repeat(64);
    const placed = stickerPlacement(content({ images: [{ x: 0, y: 0, w: 10, h: 10, hash, type: "image/png", alt: "" }] }), 800)!;
    expect(placed.skippedPictures).toBe(1);
    expect(placed.layers).toBeNull();
  });
  it("is nothing for a sticker that holds only pictures, or that is not a sticker", () => {
    const hash = "a".repeat(64);
    expect(stickerPlacement(content({ ink: { strokes: [], shapes: [] }, images: [{ x: 0, y: 0, w: 10, h: 10, hash, type: "image/png", alt: "" }] }), 800)).toBeNull();
    expect(stickerPlacement({ nope: true }, 800)).toBeNull();
  });
});

describe("which surface takes a sticker", () => {
  const read = (over: Record<string, unknown> = {}) => decodeSticker(content(over))!;
  const text = { x: 0, y: 0, w: 100, text: "字", size: 22, color: "#1f1f1f", align: "left" };
  const picture = { x: 0, y: 0, w: 10, h: 10, hash: "b".repeat(64), type: "image/png", alt: "" };
  it("a page takes handwriting or text; a board only handwriting", () => {
    expect(stickerPlaceability(read(), "page")).toBe("ok");
    expect(stickerPlaceability(read(), "board")).toBe("ok");
    expect(stickerPlaceability(read({ ink: { strokes: [], shapes: [] }, texts: [text] }), "page")).toBe("ok");
    expect(stickerPlaceability(read({ ink: { strokes: [], shapes: [] }, texts: [text] }), "board")).toBe("needs-handwriting");
  });
  it("a sticker of only pictures is grey on a board, and on a page until a picture is on this device", () => {
    const only = read({ ink: { strokes: [], shapes: [] }, images: [picture] });
    expect(stickerPlaceability(only, "page")).toBe("picture-not-here");
    expect(stickerPlaceability({ ...only, images: only.images.map((image) => ({ ...image, src: "/api/media/a.png" })) }, "page")).toBe("ok");
    expect(stickerPlaceability(only, "board")).toBe("only-pictures");
  });
  it("a sticker that needs a newer version cannot be placed", () => {
    expect(stickerPlaceability(read({ v: 2 }), "page")).toBe("needs-newer-version");
    expect(stickerPlaceability(read({ requires: ["spin"] }), "board")).toBe("needs-newer-version");
  });
});

describe("the panel's tabs and search", () => {
  const live = [sticker("cat", { name: "貓", set_name: "動物", favourite: true }), sticker("dog", { name: "狗", set_name: "動物" }), sticker("star", { name: "星星" }), sticker("tree", { name: "樹", set_name: "植物" })];
  const gone = [sticker("old", { name: "舊的", deleted_at: "2026-12-05T00:00:00Z" })];
  it("lists recent and favourites when they hold something, the sets with 「未分類」 last, and recently deleted last of all", () => {
    expect(stickerTabs(live, gone, ["tree", "missing"]).map((x) => x.id)).toEqual(["recent", "favourites", "set:動物", "set:植物", "set:", "builtin", "deleted"]);
    expect(stickerTabs(live, [], []).map((x) => x.id)).toEqual(["favourites", "set:動物", "set:植物", "set:", "builtin", "deleted"]);
  });
  it("recent keeps the order they were placed in and skips what no longer exists", () => {
    expect(stickersOfTab("recent", live, gone, ["tree", "missing", "cat"]).map((s) => s.id)).toEqual(["tree", "cat"]);
  });
  it("opens on the first tab that holds something", () => {
    expect(defaultStickerTab(stickerTabs(live, gone, ["tree"]))).toBe("recent");
    expect(defaultStickerTab(stickerTabs(live, gone, []))).toBe("favourites");
    expect(defaultStickerTab(stickerTabs([], gone, []))).toBe("builtin"); // no stickers of their own: the ones that come with the app
  });
  it("searches names and set names, every word, any case", () => {
    const labels = { unnamed: "Untitled", unsorted: "Unsorted" };
    expect(searchStickers(live, "動物", labels).map((s) => s.id)).toEqual(["cat", "dog"]);
    expect(searchStickers(live, "動物 貓", labels).map((s) => s.id)).toEqual(["cat"]);
    expect(searchStickers(live, "unsorted", labels).map((s) => s.id)).toEqual(["star"]);
    expect(searchStickers(live, "  ", labels)).toHaveLength(4);
  });
});

describe("最近用過", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  it("puts the sticker first once, keeps at most 24", () => {
    const list = Array.from({ length: 24 }, (_, i) => id(i));
    const next = withRecentSticker(list, id(5));
    expect(next[0]).toBe(id(5));
    expect(next).toHaveLength(24);
    expect(withRecentSticker(list, id(99))).toHaveLength(24);
    expect(withRecentSticker(list, id(99))).not.toContain(id(23));
  });
  it("reads back only a list of ids", () => {
    expect(parseRecentStickers([id(1)])).toEqual([id(1)]);
    expect(parseRecentStickers(["nope"])).toBeNull();
    expect(parseRecentStickers("x")).toBeNull();
  });
});
