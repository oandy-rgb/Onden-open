// The page surface holds one list of pictures and placed stickers; the note stores two attributes (lib/data/pageImagesWriter).
// A change to one writes one; a change to both is one write, never two that can come apart.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodePageImages, joinPagePictures, splitPagePictures, type PageImage } from "@onden/markdown/page-images";

const writes = vi.hoisted(() => ({ one: [] as string[], both: [] as Array<Array<{ key: string; base: string | null }>> }));
vi.mock("../lib/data/pageLayerWriter", () => ({
  savePageLayer: (_id: string, key: string) => { writes.one.push(key); },
  savePageLayers: (_id: string, layers: Array<{ key: string; base: string | null }>) => { writes.both.push(layers); },
}));

const { savePageImages } = await import("../lib/data/pageImagesWriter");

const picture: PageImage = { id: "p", x: 0, y: 0, w: 80, h: 80, src: "/api/media/a.png", alt: "", updated_at: "2026-12-25T00:00:00Z" };
const sticker: PageImage = { ...picture, id: "k", src: "", art: { v: 1, box: { w: 10, h: 10 } } };
const list = (...images: PageImage[]) => encodePageImages({ v: 1, pages: { page: { images } } });

beforeEach(() => { writes.one = []; writes.both = []; });

describe("saving a page's pictures and stickers", () => {
  it("writes only the attribute that changed", () => {
    savePageImages("n", list({ ...picture, x: 5 }, sticker), list(picture, sticker));
    expect(writes.one).toEqual(["page_images"]);
    savePageImages("n", list(picture, { ...sticker, x: 5 }), list(picture, sticker));
    expect(writes.one).toEqual(["page_images", "page_stickers"]);
    expect(writes.both).toEqual([]);
  });

  it("writes both at once when one step changed both, each from its own stored value", () => {
    const base = list(picture, sticker);
    savePageImages("n", list({ ...picture, x: 5 }, { ...sticker, x: 5 }), base);
    expect(writes.one).toEqual([]);
    expect(writes.both).toHaveLength(1);
    const stored = splitPagePictures(base);
    expect(writes.both[0]!.map((l) => [l.key, l.base])).toEqual([["page_images", stored.page_images], ["page_stickers", stored.page_stickers]]);
    expect(joinPagePictures(stored.page_images, stored.page_stickers)).toBe(base);
  });
});
