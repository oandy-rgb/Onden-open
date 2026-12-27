import { describe, expect, it } from "vitest";
import { decodePageImages, encodePageImages, mergePageImages, type PageImage } from "./pageImages.js";
import { fillPendingPictures, pendingPictureHref, placedStickerMarkup, placedStickersUnder, stickerEdgePicture, stickerEdgePictures, stickerHasEdge, withStickerEdge, type PictureHref, type StickerArt } from "./placedSticker.js";
import { STICKER_EDGE_WIDTH, stickerEdgeOutline, type PictureCover } from "./stickerEdge.js";

const loops = (d: string) => d.split("Z").filter(Boolean).map((part) => part.slice(1).split("L").map((p) => p.split(" ").map(Number) as [number, number]));
const art = (patch: Partial<StickerArt>): StickerArt => ({ v: 1, box: { w: 100, h: 100 }, ink: { strokes: [], shapes: [] }, texts: [], images: [], ...patch });
const line = (points: Array<[number, number]>, size = 4) => ({ id: "s", toolId: "uniform" as const, color: "#15130d", size, points });
const entry = (a: StickerArt, patch: Partial<PageImage> = {}): PageImage => ({ id: "p", x: 100, y: 200, w: 100, h: 100, src: "", alt: "", updated_at: "", art: a, fx: { edge: "white" }, ...patch });

describe("the white edge of a sticker", () => {
  it("is off unless asked for, and only the setting is stored", () => {
    expect(withStickerEdge(undefined, true)).toEqual({ edge: "white" });
    expect(withStickerEdge({ edge: "white" }, false)).toBeUndefined();
    expect(withStickerEdge({ edge: "white", other: 1 }, false)).toEqual({ other: 1 });
    const a = art({ ink: { strokes: [line([[10, 10], [90, 90]])], shapes: [] } });
    const plain = entry(a, { fx: undefined });
    expect(stickerHasEdge(plain)).toBe(false);
    expect(placedStickerMarkup(plain)).not.toContain('fill="#fff"');
    expect(placedStickerMarkup(entry(a))).toContain('fill="#fff"');
    const stored = encodePageImages({ v: 1, pages: { page: { images: [entry(a)] } } });
    expect(JSON.parse(stored).pages.page.images[0].fx).toEqual({ edge: "white" });
    expect(stored).not.toContain("<svg");
    expect(stickerHasEdge(decodePageImages(stored).pages.page!.images[0]!)).toBe(true);
  });

  it("is as wide on a big sticker as on a small one", () => {
    for (const length of [60, 600]) {
      const edge = stickerEdgeOutline({ lines: [{ points: [[0, 0], [length, 0]], radius: 3 }], covers: [] })!;
      expect(Math.abs(edge.maxY - (3 + STICKER_EDGE_WIDTH))).toBeLessThan(1);
      expect(Math.abs(edge.minY + (3 + STICKER_EDGE_WIDTH))).toBeLessThan(1);
      expect(Math.abs(edge.maxX - (length + 3 + STICKER_EDGE_WIDTH))).toBeLessThan(1);
    }
  });

  it("closes a small gap and leaves a large one", () => {
    const pieces = (gap: number) => loops(stickerEdgeOutline({ lines: [{ points: [[0, 0], [100, 0]], radius: 2 }, { points: [[100 + gap, 0], [200 + gap, 0]], radius: 2 }], covers: [] })!.d).length;
    expect(pieces(30)).toBe(1);
    expect(pieces(90)).toBe(2);
  });

  it("is cut around the outside: a ring is filled, one loop", () => {
    const ring = Array.from({ length: 41 }, (_, i): [number, number] => [150 + 120 * Math.cos((i / 40) * 2 * Math.PI), 150 + 120 * Math.sin((i / 40) * 2 * Math.PI)]);
    const edge = stickerEdgeOutline({ lines: [{ points: ring, radius: 2 }], covers: [] })!;
    expect(loops(edge.d)).toHaveLength(1);
    expect(edge.maxX - edge.minX).toBeGreaterThan(260);
  });

  it("follows a transparent picture's opaque pixels, and frames an opaque one with round corners", () => {
    const src = "/api/media/a.png";
    const a = art({ images: [{ x: 0, y: 0, w: 100, h: 100, src, alt: "" }] });
    const dot: PictureCover = { w: 10, h: 10, alpha: Uint8Array.from({ length: 100 }, (_, i) => ([44, 45, 54, 55].includes(i) ? 255 : 0)) };
    const size = { w: 200, h: 200 };
    const followed = stickerEdgePicture(a, size, () => dot)!;
    const framed = stickerEdgePicture(a, size)!;
    expect(followed.width).toBeLessThan(0.6);
    expect(framed.width).toBeGreaterThan(1.1);
    const href = Object.assign((s: string) => s, { cover: () => dot }) as PictureHref;
    expect(placedStickerMarkup(entry(a), href)).not.toEqual(placedStickerMarkup(entry(a), (s) => s));
    // Round corners: no point of the frame reaches into the corner of its own bounding box.
    const edge = stickerEdgeOutline({ lines: [{ points: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]], radius: 0 }], covers: [] })!;
    const nearest = Math.min(...loops(edge.d)[0]!.map(([x, y]) => Math.hypot(x - edge.minX, y - edge.minY)));
    expect(nearest).toBeGreaterThan(STICKER_EDGE_WIDTH * 0.35);
  });

  it("follows a drawing shipped with the app, under the address a host is told to decode", () => {
    const drawn = art({ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M8 8h8v8H8Z"/></svg>' });
    const dot: PictureCover = { w: 10, h: 10, alpha: Uint8Array.from({ length: 100 }, (_, i) => ([44, 45, 54, 55].includes(i) ? 255 : 0)) };
    const [address, ...more] = stickerEdgePictures(drawn);
    expect(more).toEqual([]);
    expect(stickerEdgePicture(drawn, { w: 200, h: 200 }, (src) => (src === address ? dot : null))!.width).toBeLessThan(0.6);
  });

  it("goes around the rectangle in a drawing the server keeps, whether or not the reader may see the picture", () => {
    const kept = placedStickerMarkup(entry(art({ images: [{ x: 0, y: 0, w: 100, h: 100, src: "/api/media/a.png", alt: "" }] })), pendingPictureHref);
    const edgeOf = (svg: string) => /<path d="([^"]+)"/.exec(svg)![1]!;
    const shown = fillPendingPictures(kept, () => "data:image/png;base64,AA=="), refused = fillPendingPictures(kept, () => null);
    expect(shown).toContain("data:image/png");
    expect(refused).not.toContain("a.png");
    expect(edgeOf(refused)).toBe(edgeOf(shown));
    expect(edgeOf(kept)).toBe(edgeOf(placedStickerMarkup(entry(art({ images: [{ x: 0, y: 0, w: 100, h: 100, src: "/api/media/b.png", alt: "" }] })), pendingPictureHref)));
  });

  it("widens what an export frames", () => {
    const a = art({ ink: { strokes: [line([[0, 0], [100, 100]])], shapes: [] } });
    const under = (fx: unknown) => placedStickersUnder({ v: 1, pages: { page: { images: [entry(a, { fx })] } } })("page")!.bounds;
    expect(under({ edge: "white" }).minX).toBeLessThan(under(undefined).minX - STICKER_EDGE_WIDTH);
  });

  it("merges a device turning the edge on with another adding a sticker", () => {
    const a = art({ ink: { strokes: [line([[10, 10], [90, 90]])], shapes: [] } });
    const value = (images: PageImage[]) => encodePageImages({ v: 1, pages: { page: { images } } });
    const base = value([entry(a, { fx: undefined })]);
    const merged = mergePageImages(base, value([entry(a, { fx: undefined }), entry(a, { id: "q", fx: undefined })]), value([entry(a)]));
    const images = decodePageImages(merged.value).pages.page!.images;
    expect(images.map((i) => [i.id, stickerHasEdge(i)])).toEqual([["p", true], ["q", false]]);
    expect(merged.conflicts).toEqual([]);
  });
});
