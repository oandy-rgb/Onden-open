import { describe, expect, it } from "vitest";
import {
  canSplitSticker, inkPages, inkRegionToSvg, placedStickerMarkup, placedStickersUnder, readStickerArt, splitSticker, stickerArtOf, stickerArtSvg, stickerPlaceRect, type StickerArt,
} from "./ink.js";
import { decodePageImages, encodePageImages, isPageImagesReadOnly, isPageSticker, joinPagePictures, mergePageImages, splitPagePictures, PAGE_STICKERS_MAX_PER_PAGE } from "./pageImages.js";
import { decodeSticker } from "./sticker.js";
import { encodeInk } from "./inkFormat.js";

const art: StickerArt = {
  v: 1, box: { w: 100, h: 50 },
  ink: {
    strokes: [{ id: "s1", toolId: "pen", color: "#1f1f1f", size: 4, points: [[0, 0], [100, 50]] }],
    shapes: [{ id: "h1", kind: "rectangle", color: "#1f1f1f", size: 2, fill: "none", start: [10, 10], end: [90, 40] }],
  },
  texts: [{ x: 0, y: 0, w: 100, text: "<b>貓", size: 22, color: "#1f1f1f", align: "left" }],
  images: [],
};
const entry = { id: "k", x: 200, y: 100, w: 200, h: 100, src: "", alt: "貓", updated_at: "2026-12-24T00:00:00Z", art };
const picture = { id: "p", x: 0, y: 0, w: 80, h: 80, src: "/api/media/a.webp", alt: "", updated_at: "" };
const stored = (images: unknown[]) => encodePageImages({ v: 1, pages: { page: { images: images as never } } });

describe("placed stickers", () => {
  it("are stored in page_stickers, apart from the pictures, and read back with them as one object each", () => {
    const { page_images, page_stickers } = splitPagePictures(stored([picture, entry]));
    expect(JSON.parse(page_images).pages.page.images.map((i: { id: string }) => i.id)).toEqual(["p"]);
    expect(page_images).not.toContain('"art"');
    expect(JSON.parse(page_stickers).pages.page.images.map((i: { id: string }) => i.id)).toEqual(["k"]);
    const joined = joinPagePictures(page_images, page_stickers)!;
    expect(decodePageImages(joined).pages.page!.images.map((i) => [i.id, isPageSticker(i), i.src])).toEqual([["p", false, "/api/media/a.webp"], ["k", true, ""]]);
    expect(splitPagePictures(joined)).toEqual({ page_images, page_stickers });
  });

  it("leave the pictures' stored value as it is when there are none", () => {
    expect(joinPagePictures(null, null)).toBeNull();
    const pictures = splitPagePictures(stored([picture])).page_images;
    expect(joinPagePictures(pictures, null)).toBe(pictures);
  });

  it("a newer version's value of either attribute opens the list read-only", () => {
    const newer = JSON.stringify({ v: 2, pages: {} });
    expect(isPageImagesReadOnly(joinPagePictures(newer, splitPagePictures(stored([entry])).page_stickers))).toBe(true);
    expect(isPageImagesReadOnly(joinPagePictures(null, newer))).toBe(true);
  });

  it("merge by id across two devices: both placed stickers stay, a move and a turn are kept", () => {
    const base = stored([entry]);
    const mine = stored([entry, { ...entry, id: "mine" }]);
    const theirs = stored([{ ...entry, x: 300, rot: 90 }, { ...entry, id: "theirs" }]);
    const { value, conflicts } = mergePageImages(base, theirs, mine);
    expect(conflicts).toEqual([]);
    const images = decodePageImages(value).pages.page!.images;
    expect(images.map((i) => i.id).sort()).toEqual(["k", "mine", "theirs"]);
    expect(images.find((i) => i.id === "k")).toMatchObject({ x: 300, rot: 90 });
  });

  it("keep a newer version's content as it is and draw it as a grey box", () => {
    const newer = { ...entry, fx: { outline: 3 }, art: { ...art, v: 2, somethingNew: true } };
    const back = decodePageImages(stored([newer])).pages.page!.images[0]!;
    expect(back.art).toEqual(newer.art);
    expect(back.fx).toEqual({ outline: 3 });
    expect(readStickerArt(back.art)).toBeNull();
    expect(placedStickerMarkup(back)).toContain('fill="#8884"');
  });

  it("are all read, however many two devices added together", () => {
    const many = Array.from({ length: PAGE_STICKERS_MAX_PER_PAGE + 3 }, (_, i) => ({ ...entry, id: `k${i}` }));
    const back = decodePageImages(stored([...many, picture])).pages.page!.images;
    expect(back.filter(isPageSticker)).toHaveLength(PAGE_STICKERS_MAX_PER_PAGE + 3);
  });
});

describe("drawing a placed sticker", () => {
  it("escapes words, takes no outside address and refuses oversized content", () => {
    const hostile = { ...art, images: [{ x: 0, y: 0, w: 1, h: 1, src: "https://example.com/x.png", alt: "" }], ink: { strokes: [{ ...art.ink.strokes[0]!, color: 'red" onload="x' }], shapes: [] } };
    const svg = stickerArtSvg(readStickerArt(hostile)!);
    expect(svg).not.toMatch(/example\.com|onload|<b>/);
    expect(readStickerArt({ ...art, texts: [{ x: 0, y: 0, w: 10, text: "x", note: "y".repeat(600_000) }] })).toBeNull();
  });

  it("shows a shipped SVG only as an image", () => {
    const svg = stickerArtSvg(readStickerArt({ ...art, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#F92F60" d="M8 8h8v8H8Z"/></svg>' })!);
    expect(svg).toContain('href="data:image/svg+xml');
    expect(svg).not.toContain("<path fill=");
  });

  it("reads an SVG of flat shapes only: anyone who can edit the note can write it, and the server rasterizes it", () => {
    const of = (inside: string, attrs = "") => readStickerArt({ ...art, svg: `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>${inside}</svg>` });
    expect(of('<ellipse cx="1" cy="1" rx="1" ry="2" transform="rotate(30 23.48 12.6)"/> <path fill="none" d="M0 0h1"/>')).not.toBeNull();
    for (const inside of [
      "<script>x()</script>", "<style>*{}</style>", "text", "&a;", "<!-- x -->",
      '<image href="file:///etc/passwd"/>', '<use href="#a"/>', '<filter id="f"><feTurbulence numOctaves="200"/></filter>',
      '<g filter="url(#f)"/>', '<rect filter="url(#f)"/>', '<rect fill="url(#f)"/>', '<rect style="fill:red"/>', '<rect onload="x()"/>', "<rect width='1'/>",
      "<svg></svg>", '<rect width="1">',
    ]) expect(of(inside), inside).toBeNull();
    expect(of("", ' onload="x()"')).toBeNull();
    expect(readStickerArt({ ...art, svg: '<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>' })).toBeNull();
    // Refused at once, however it is padded.
    const from = performance.now();
    for (const pad of [" ".repeat(400_000), '<rect x="1"/>'.repeat(30_000), ' x="1"'.repeat(60_000)]) expect(of(`${pad}<`)).toBeNull();
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it("is on the exported page of a handwriting note, turned, also when the page has no strokes", () => {
    const empty = encodeInk({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });
    const pages = inkPages(empty, {}, placedStickersUnder(stored([{ ...entry, rot: 45 }])));
    expect(pages).toHaveLength(1);
    expect(pages[0]!.draw()).toContain('transform="rotate(45.0 300.0 150.0)"');
    expect(inkPages(empty, {}, placedStickersUnder(null))).toHaveLength(0);
  });

  it("is in a quoted area even where pictures cannot be loaded", () => {
    const ink = encodeInk({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });
    const found = inkRegionToSvg(ink, { page: "page", x: 150, y: 50, w: 300, h: 200 }, { images: stored([entry]), sticker: (s) => placedStickerMarkup(s) });
    expect(found.kind).toBe("picture");
  });
});

describe("placing", () => {
  const page = { width: 1000, height: 2000 };
  const visible = { x: 400, y: 600, w: 300, h: 500 };
  it("lands in the middle of what is visible, sized to it", () => {
    const r = stickerPlaceRect({ w: 600, h: 300 }, visible, page);
    expect(r).toMatchObject({ w: 180, h: 90 });
    expect([r.x + r.w / 2, r.y + r.h / 2]).toEqual([550, 850]);
    expect(stickerPlaceRect({ w: 100, h: 100 }, visible, page)).toMatchObject({ w: 100, h: 100 });
    // A small one is enlarged so it can be taken hold of.
    expect(stickerPlaceRect({ w: 30, h: 15 }, visible, page)).toMatchObject({ w: 75, h: 40 });
  });
  it("never stacks exactly on the last ones", () => {
    const taken: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (let i = 0; i < 5; i++) taken.push(stickerPlaceRect({ w: 100, h: 100 }, visible, page, taken));
    expect(new Set(taken.map((r) => `${r.x},${r.y}`)).size).toBe(5);
  });
});

describe("making and splitting", () => {
  it("grows a saved sticker's box to hold its lines at the width they are drawn", () => {
    // as 「存成貼紙」 measures it: along the middle of each line
    const saved = decodeSticker({ v: 1, box: { w: 100, h: 50 }, texts: [], images: [], ink: { strokes: [], shapes: [{ id: "s1", kind: "rectangle", start: [0, 0], end: [100, 50], color: "#000000", size: 20 }] } })!;
    const made = stickerArtOf(saved, () => null)!.art;
    expect(made.box).toEqual({ w: 120, h: 70 });
    expect(made.ink.shapes[0]).toMatchObject({ start: [10, 10], end: [110, 60] });
    // placing a box that already holds its lines moves nothing
    expect(stickerArtOf({ ...saved, box: made.box, ink: made.ink }, () => null)!.art).toEqual(made);
  });

  it("makes page art from a library sticker, leaving out pictures this device does not have", () => {
    const content = decodeSticker({ v: 1, box: { w: 10, h: 10 }, ink: { strokes: art.ink.strokes, shapes: [] }, texts: [], images: [{ x: 0, y: 0, w: 5, h: 5, hash: "a".repeat(64), type: "image/png" }] })!;
    expect(stickerArtOf(content, () => null)).toMatchObject({ missing: 1, art: { images: [] } });
    expect(stickerArtOf(content, () => "/api/media/b.png")!.art.images[0]!.src).toBe("/api/media/b.png");
    expect(stickerArtOf({ ...content, ink: { strokes: [], shapes: [] } }, () => null)).toBeNull();
  });

  it("turns back into strokes, shapes and words where it lies", () => {
    let n = 0;
    const flat = splitSticker(entry, art, () => `n${++n}`);
    expect(flat.ink.strokes[0]!.points).toEqual([[200, 100], [400, 200]]);
    expect(flat.ink.shapes[0]).toMatchObject({ start: [220, 120], end: [380, 180], size: 4 });
    expect(flat.texts[0]).toMatchObject({ w: 200, size: 32 });
    const turned = splitSticker({ ...entry, rot: 180 }, art, () => `n${++n}`);
    expect(turned.ink.strokes[0]!.points).toEqual([[400, 200], [200, 100]]);
    expect(turned.ink.shapes).toEqual([]);
    expect(turned.ink.strokes).toHaveLength(2);
    expect(canSplitSticker(art)).toBe(true);
    expect(canSplitSticker({ ...art, svg: "<svg/>" })).toBe(false);
  });
});
