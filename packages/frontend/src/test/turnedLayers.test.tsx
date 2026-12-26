// A turned picture or sticker counts as large as it looks: to the select frame, when it is dragged, for how tall its page is, and
// in a quoted area.
import { describe, expect, it } from "vitest";
import { encodeInk, inkRegionToSvg } from "@onden/markdown/ink";
import { layersInRect, pageClipBounds, placeLayers } from "../lib/ink/pageClip";
import { handleShifts, moved } from "../lib/pageImages";

/** 200 × 40 turned a quarter: it looks 40 wide and 200 tall, from y 20 to 220. */
const bar = { id: "a", x: 100, y: 100, w: 200, h: 40, rot: 90, src: `/api/media/${"a".repeat(32)}.png`, alt: "", updated_at: "" };

describe("a turned picture", () => {
  it("is taken by a frame that touches what is seen, and not by one that only touches where it was", () => {
    const contents = { texts: [], images: [bar] };
    expect(layersInRect(contents, { x1: 190, y1: 200, x2: 260, y2: 210 }).imageIds).toEqual(["a"]);
    expect(layersInRect(contents, { x1: 105, y1: 105, x2: 120, y2: 130 }).imageIds).toEqual([]);
    expect(pageClipBounds({ ink: null, layers: { texts: [], images: [bar] } })).toEqual({ x1: 180, y1: 20, x2: 220, y2: 220 });
  });

  it("is dragged until what is seen reaches the edge, no further", () => {
    expect(moved(bar, -1000, -1000, 1000, 1000)).toMatchObject({ x: -80, y: 80 });
    expect(moved(bar, 1000, 1000, 1000, 1000)).toMatchObject({ x: 880, y: 880 });
  });

  it("pasted near an edge keeps what is seen on the page", () => {
    const [placed] = placeLayers({ texts: [], images: [bar] }, -180, 0, { width: 1000, height: 1000 }).images;
    expect(placed).toMatchObject({ x: -80, y: 100 });
  });

  it("is in a quoted area it reaches into", () => {
    const images = JSON.stringify({ v: 1, pages: { page: { images: [bar] } } });
    const ink = encodeInk({ version: 1, page: { width: 1000 }, strokes: [{ id: "s", points: [[900, 900], [950, 950]], color: "#000", size: 4, toolId: "pen" }], erased: {} });
    const drawn = inkRegionToSvg(ink, { page: "page", x: 185, y: 190, w: 30, h: 24 }, { images, withImages: true });
    expect(drawn).toMatchObject({ kind: "picture", svg: expect.stringContaining("<image ") });
  });
});

describe("handles of a picture at the page's corner", () => {
  const page = { width: 300, height: 400 };

  it("leaves every handle where it is when the picture is clear of the edges", () => {
    expect(handleShifts({ x: 100, y: 100, w: 100, h: 100 }, false, page)).toEqual({});
  });

  it("brings the ones that would hang off the page back onto the paper", () => {
    expect(handleShifts({ x: 0, y: 0, w: 100, h: 100 }, false, page)).toEqual({ nw: { x: 8, y: 8 }, ne: { x: 0, y: 8 }, sw: { x: 8, y: 0 } });
    // a small box pushes its handles further out, and the turn handle under it
    expect(handleShifts({ x: 250, y: 350, w: 50, h: 50 }, true, page)).toMatchObject({ se: { x: -22, y: -22 }, turn: { y: -54 } });
  });

  it("moves a turned picture's handle back along the turned sides", () => {
    // turned half round, the box's own south-east handle is the one in the page's top-left corner
    const { se } = handleShifts({ x: 0, y: 0, w: 100, h: 100, rot: 180 }, false, page);
    expect(se!.x).toBeCloseTo(-8);
    expect(se!.y).toBeCloseTo(-8);
  });
});
