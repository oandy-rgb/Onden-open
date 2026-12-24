import { describe, expect, it } from "vitest";
import { compressToBase64 } from "lz-string";
import { decodeExcalidraw, isExcalidrawFile, withoutPluginFrontmatter } from "./excalidraw";
import { elementsToInk, type ExcalidrawElement } from "./excalidrawElements";
import { convertDrawings } from "./drawingImport";
import { decodeInk, encodeInk } from "@onden/markdown/ink";

// An Obsidian Excalidraw note becomes a handwriting page: freehand strokes
// keep their points (offset by x/y), pressure, colour and width; lines and
// arrows become strokes; shapes, text and pictures become the page's shapes,
// text boxes and pictures; what can't be drawn is reported, not dropped.
const scene = {
  type: "excalidraw", version: 2, source: "obsidian",
  elements: [
    { id: "f1", type: "freedraw", x: 100, y: 50, width: 20, height: 10, angle: 0, strokeColor: "#e03131", strokeWidth: 2,
      points: [[0, 0], [10, 5], [20, 10]], pressures: [0.2, 0.5, 0.8], simulatePressure: false, isDeleted: false },
    { id: "gone", type: "freedraw", x: 0, y: 0, points: [[0, 0], [5, 5]], isDeleted: true },
    { id: "f2", type: "freedraw", x: 120, y: 60, strokeWidth: 1, points: [[0, 0], [4, 4]], pressures: [], simulatePressure: true },
    { id: "a1", type: "arrow", x: 100, y: 100, strokeColor: "#1e1e1e", strokeWidth: 2, points: [[0, 0], [50, 0]] },
    { id: "l1", type: "line", x: 100, y: 120, strokeWidth: 1, points: [[0, 0], [0, 30]] },
    { id: "img", type: "image", x: 0, y: 0, fileId: "abc" },
    { id: "fr", type: "frame", x: 0, y: 0 },
    { id: "t1", type: "text", x: 100, y: 60, width: 60, height: 25, fontSize: 20, text: "Label", originalText: "Label", strokeColor: "#1e1e1e" },
  ],
  appState: { viewBackgroundColor: "#ffffff" }, files: {},
};

const note = (block: string, extra = "") => `---

excalidraw-plugin: parsed
tags: [excalidraw]

---
==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette.

${extra}

# Excalidraw Data

## Text Elements
Label ^t1

%%
## Drawing
${block}
%%`;
// The plugin wraps the compressed text in short lines with blank lines between.
const compressed = "```compressed-json\n" + compressToBase64(JSON.stringify(scene)).replace(/(.{64})/g, "$1\n\n") + "\n```";
const plain = "```json\n" + JSON.stringify(scene) + "\n```";

describe("excalidraw → handwriting", () => {
  it("recognises drawings by file name or the plugin's frontmatter", () => {
    expect(isExcalidrawFile("畫畫/2024-12-30.excalidraw.md", "")).toBe(true);
    expect(isExcalidrawFile("notes/sketch.md", note(plain))).toBe(true);
    expect(isExcalidrawFile("notes/plain.md", "# Hello")).toBe(false);
  });

  it.each([["compressed-json", compressed], ["json", plain]])("decodes a %s drawing", (_kind, block) => {
    const result = decodeExcalidraw("畫畫/2024-12-30 11.51.22.excalidraw.md", note(block, "My caption."))!;
    expect(result.title).toBe("2024-12-30 11.51.22");
    // Deleted elements are gone; freedraw, arrow (+2 head strokes) and line drawn.
    expect(result.doc.strokes.map((s) => s.id)).toEqual(["f1", "f2", "a1", "a1-head0", "a1-head1", "l1"]);
    const f1 = result.doc.strokes[0];
    expect(f1.color).toBe("#e03131");
    expect(f1.toolId).toBe("pen");
    // Points keep their shape, moved to the page margin, with real pressure.
    expect(f1.points[0]).toEqual([24, 24, 0.2]);
    expect(f1.points[2]).toEqual([44, 34, 0.8]);
    // Simulated pressure → no pressure samples (the pen simulates it).
    expect(result.doc.strokes[1].points[0]).toHaveLength(2);
    expect(result.skipped).toEqual(expect.arrayContaining([
      { type: "image", count: 1, reason: expect.stringContaining("data is not in the drawing") },
      { type: "frame", count: 1, reason: expect.stringContaining("frames") },
    ]));
    // The drawing's text is on the page, not in the note's text.
    expect(result.boxes.map((b) => b.text)).toEqual(["Label"]);
    expect(result.skipped.some((s) => s.type === "text")).toBe(false);
    // The note's own text; no plugin banner or data, and not the drawing's labels.
    expect(result.body).toContain("My caption.");
    expect(result.body).not.toContain("Label");
    expect(result.body).not.toContain("EXCALIDRAW VIEW");
    expect(result.body).not.toContain("Excalidraw Data");
    // The plugin's frontmatter (its key, its #excalidraw tag) is dropped; the
    // old name becomes an alias so Obsidian's [[2024-12-30 11.51.22.excalidraw]]
    // links keep resolving. The original file is not kept.
    expect(result.body.startsWith('---\naliases: ["2024-12-30 11.51.22.excalidraw"]\n---\n')).toBe(true);
    expect(result).not.toHaveProperty("source");
    // It is an ordinary handwriting page for the one ink_data codec.
    expect(decodeInk(encodeInk(result.doc)).kind).toBe("page");
  });

  it("fits a wide drawing to the page width and scales stroke sizes with it", () => {
    const wide = { ...scene, elements: [{ id: "w", type: "freedraw", x: -1000, y: 0, strokeWidth: 2, points: [[0, 0], [1904, 0], [1904, 10]], pressures: [], simulatePressure: true }] };
    const result = decodeExcalidraw("w.excalidraw.md", note("```json\n" + JSON.stringify(wide) + "\n```"))!;
    const xs = result.doc.strokes[0].points.map((p) => p[0]);
    expect(Math.min(...xs)).toBe(24);
    expect(Math.max(...xs)).toBeCloseTo(976, 0);
    expect(result.doc.strokes[0].size).toBeCloseTo(2 * 4.25 * 0.5, 1);
  });

  it("returns null when there is no readable drawing, including one that parses but is malformed", () => {
    expect(decodeExcalidraw("x.excalidraw.md", "# just text")).toBeNull();
    expect(decodeExcalidraw("x.excalidraw.md", note("```compressed-json\nnot-base64!!\n```"))).toBeNull();
    expect(decodeExcalidraw("x.excalidraw.md", note('```json\n{"elements": 3}\n```'))).toBeNull();
    // one unreadable element is not an unreadable drawing: it is left out and named
    expect(decodeExcalidraw("x.excalidraw.md", note('```json\n{"elements": [{"type": "freedraw", "points": "nope"}]}\n```'))!.skipped)
      .toEqual([{ type: "freedraw", count: 1, reason: "an element holds a value that is not a number" }]);
  });

  it("adds the old name to aliases the note already has, in its own YAML form", () => {
    const drawingPart = note(plain).split("---\n").slice(2).join("---\n");
    const front = (yaml: string) => decodeExcalidraw("d/x.excalidraw.md", `---\n${yaml}\n---\n${drawingPart}`)!.body.split("\n---\n")[0];
    expect(front("aliases: [mine]")).toBe('---\naliases: [mine, "x.excalidraw"]');
    expect(front("aliases: []")).toBe('---\naliases: ["x.excalidraw"]');
    expect(front("aliases: mine")).toBe('---\naliases: [mine, "x.excalidraw"]');
    expect(front("aliases:\n  - mine\ntags: [a]")).toBe('---\naliases:\n  - mine\n  - "x.excalidraw"\ntags: [a]');
    // Already there: left as written.
    expect(front('aliases: ["x.excalidraw"]')).toBe('---\naliases: ["x.excalidraw"]');
    // No frontmatter at all: one is made for the alias.
    expect(decodeExcalidraw("d/x.excalidraw.md", plain)!.body.startsWith('---\naliases: ["x.excalidraw"]\n---\n')).toBe(true);
  });

  it("rotates about the centre of the points' bounds, and blends translucent strokes toward the page", () => {
    // Points left of x (negative): a half-turn about their own centre keeps them in place, reversed.
    // An unrotated reference at x = 0 pins the page offset (24).
    const turned = { elements: [
      { id: "ref", type: "line", x: 0, y: 100, strokeWidth: 1, points: [[0, 0], [1, 0]] },
      { id: "r", type: "line", x: 100, y: 100, angle: Math.PI, strokeWidth: 1, opacity: 50, strokeColor: "#000000", points: [[-40, 0], [-20, 0]] },
    ] };
    const r = decodeExcalidraw("r.excalidraw.md", note("```json\n" + JSON.stringify(turned) + "\n```"))!;
    const [a, b] = r.doc.strokes[1].points;
    // Scene 60..80, reversed in place (about x 70) — not swung to 120..140 around x + width/2.
    expect([a[0], b[0]]).toEqual([24 + 80, 24 + 60]);
    expect(r.doc.strokes[1].color).toBe("#808080");
  });

  it("drops only the plugin's own frontmatter, in every tags form", () => {
    expect(withoutPluginFrontmatter("excalidraw-plugin: parsed\nexcalidraw-export-dark: false\ntitle: Mine")).toBe("title: Mine");
    expect(withoutPluginFrontmatter("tags: [excalidraw]")).toBe("");
    expect(withoutPluginFrontmatter("tags: [study, excalidraw, \"#Excalidraw\"]")).toBe("tags: [study]");
    expect(withoutPluginFrontmatter("tags: excalidraw")).toBe("");
    expect(withoutPluginFrontmatter("tags: math")).toBe("tags: math");
    expect(withoutPluginFrontmatter("tags:\n  - excalidraw\n  - math\naliases: [a]")).toBe("tags:\n  - math\naliases: [a]");
    expect(withoutPluginFrontmatter("tags:\n  - excalidraw\naliases: [a]")).toBe("aliases: [a]");
    // A multi-line plugin value goes with its key.
    expect(withoutPluginFrontmatter("excalidraw-css: |\n  a { }\n  b { }\ncssclasses: x")).toBe("cssclasses: x");
  });

  describe("elements → page objects", () => {
    const turn = (deg: number) => (deg * Math.PI) / 180;
    const shape = (over: ExcalidrawElement): ExcalidrawElement => ({ id: "s", x: 100, y: 100, width: 200, height: 100, angle: 0, strokeColor: "#e03131", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, ...over });
    // A reference stroke at the scene origin pins the page offset (24) so positions are easy to read.
    const origin: ExcalidrawElement = { id: "o", type: "line", x: 0, y: 0, points: [[0, 0], [1, 0]] };

    it("a rectangle becomes a rectangle shape, a rounded one a rounded rectangle, an ellipse and a diamond their own kinds", () => {
      const page = elementsToInk([origin, shape({ id: "r", type: "rectangle" }), shape({ id: "rr", type: "rectangle", roundness: { type: 3 } }), shape({ id: "e", type: "ellipse" }), shape({ id: "d", type: "diamond" })]);
      expect(page.shapes.map((s) => [s.id, s.kind])).toEqual([["r", "rectangle"], ["rr", "roundedRectangle"], ["e", "ellipse"], ["d", "diamond"]]);
      expect(page.shapes[0]).toMatchObject({ start: [124, 124], end: [324, 224], color: "#e03131" });
      expect(page.shapes[0]).not.toHaveProperty("fill");
      expect(page.skipped).toEqual([]);
    });

    it("a painted background becomes a solid fill; a transparent one or an unpainted style does not", () => {
      const page = elementsToInk([
        shape({ id: "a", type: "rectangle", backgroundColor: "#e03131" }),
        shape({ id: "b", type: "ellipse", backgroundColor: "#ffc9c9", fillStyle: "hachure" }),
        shape({ id: "c", type: "diamond", backgroundColor: "transparent" }),
        shape({ id: "d", type: "rectangle", backgroundColor: "#e03131", fillStyle: "zigzag" }),
      ]);
      expect(page.shapes.map((s) => [s.id, s.fill])).toEqual([["a", "solid"], ["b", "solid"], ["c", undefined], ["d", undefined]]);
      // The fill takes the outline's colour (one colour per shape); a different background says so.
      expect(page.skipped).toEqual([{ type: "ellipse", count: 1, reason: expect.stringContaining("outline colour") }]);
    });

    it("a rotated shape becomes the line along its turned outline, at the right angle", () => {
      // A 200×100 rectangle turned a quarter: it is 100 wide and 200 tall about the same centre (200, 150).
      const page = elementsToInk([shape({ id: "q", type: "rectangle", angle: turn(90) })]);
      expect(page.shapes).toEqual([]);
      const [outline] = page.strokes;
      expect(outline.id).toBe("q");
      const xs = outline.points.map((p) => p[0]), ys = outline.points.map((p) => p[1]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100, 1);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(200, 1);
      // Corners (100,100) (300,100) (300,200) (100,200) turned 90° about (200,150) → (250,50) (250,250) (150,250) (150,50);
      // the page offset moves the top-left (150,50) to (24,24).
      const at = new Set(outline.points.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`));
      for (const corner of ["124,224", "124,24", "24,224", "24,24"]) expect(at).toContain(corner);
      // Every point stays on the turned rectangle's edges (x = 24 or 124, or y = 24 or 224): the edges are straight.
      expect(outline.points.every(([x, y]) => [24, 124].includes(Math.round(x)) || [24, 224].includes(Math.round(y)))).toBe(true);
    });

    it("a rotated filled shape says only its outline is kept; a rotated line keeps its angle too", () => {
      const filled = elementsToInk([shape({ id: "f", type: "ellipse", angle: turn(30), backgroundColor: "#e03131" })]);
      expect(filled.skipped).toEqual([{ type: "ellipse", count: 1, reason: expect.stringContaining("keep only their outline") }]);
      // A half-turned line (angle π) about its own centre is the same segment, reversed.
      const [line] = elementsToInk([{ id: "l", type: "line", x: 0, y: 0, angle: Math.PI, points: [[0, 0], [100, 0]] }]).strokes;
      expect([line.points[0][0], line.points[1][0]]).toEqual([124, 24]);
    });

    it("text becomes a text box with its position, size and colour; a label in a shape sits in the shape's middle", () => {
      const page = elementsToInk([
        origin,
        { id: "t", type: "text", x: 50, y: 60, width: 100, height: 25, fontSize: 20, text: "Hello", strokeColor: "#1971c2", textAlign: "left" },
        shape({ id: "box", type: "rectangle" }),
        { id: "in", type: "text", x: 0, y: 0, width: 40, height: 25, fontSize: 16, text: "Inside", containerId: "box", textAlign: "center" },
      ]);
      const [free, inside] = page.boxes;
      expect(free).toMatchObject({ id: "t", text: "Hello", size: 20, color: "#1971c2", align: "left", x: 74, y: 84 });
      // Container centre (200, 150) → the box's middle, not the text's own corner.
      expect(inside.align).toBe("center");
      expect(inside.x + inside.w / 2).toBeCloseTo(200 + 24, 0);
      expect(inside.y + 12.5).toBeCloseTo(150 + 24, 0);
    });

    it("a picture becomes a page picture with its file; one file shown twice is one file", () => {
      const dataURL = "data:image/png;base64,iVBORw0KGgo=";
      const image = (id: string, x: number): ExcalidrawElement => ({ id, type: "image", fileId: "f1", x, y: 10, width: 200, height: 100 });
      const page = elementsToInk([origin, image("i1", 0), image("i2", 300), { id: "bad", type: "image", fileId: "none", x: 0, y: 0, width: 5, height: 5 }], { f1: { dataURL, mimeType: "image/png" } });
      expect(page.images.map((i) => [i.id, i.fileId, i.ext, i.x, i.y, i.w, i.h, i.base64])).toEqual([
        ["i1", "f1", ".png", 24, 34, 200, 100, "iVBORw0KGgo="], ["i2", "f1", ".png", 324, 34, 200, 100, "iVBORw0KGgo="],
      ]);
      expect(page.skipped).toEqual([{ type: "image", count: 1, reason: expect.stringContaining("data is not in the drawing") }]);
      const turned = elementsToInk([{ ...image("r", 0), angle: turn(45) }], { f1: { dataURL } });
      expect(turned.skipped).toEqual([{ type: "image", count: 1, reason: expect.stringContaining("rotated pictures") }]);
    });

    it("a picture's file goes up beside the note, named by its order, never by the Excalidraw file id; the page names that file", () => {
      const hash = "3f2a9c41d0b7e6a58c1f2e3d4b5a69788f7e6d5c";
      const dataURL = "data:image/png;base64,iVBORw0KGgo=";
      const withPictures = { ...scene, elements: [
        { id: "p1", type: "image", fileId: hash, x: 0, y: 0, width: 50, height: 50 },
        { id: "p2", type: "image", fileId: "other", x: 60, y: 0, width: 50, height: 50 },
        { id: "p3", type: "image", fileId: hash, x: 120, y: 0, width: 50, height: 50 },
      ], files: { [hash]: { dataURL, mimeType: "image/png" }, other: { dataURL, mimeType: "image/png" } } };
      const { files } = convertDrawings([{ path: "d/x.excalidraw.md", content: note("```json\n" + JSON.stringify(withPictures) + "\n```") }]);
      const pictures = files.filter((f) => "kind" in f && f.kind === "image");
      expect(pictures.map((f) => f.path)).toEqual(["d/x.excalidraw.files/image-1.png", "d/x.excalidraw.files/image-2.png"]);
      expect(JSON.stringify(files.map((f) => f.path))).not.toContain(hash);
      const drawing = files.find((f) => "kind" in f && f.kind === "drawing") as { page_images: string };
      const srcs = Object.values(JSON.parse(drawing.page_images).pages as Record<string, { images: Array<{ src: string }> }>).flatMap((p) => p.images.map((i) => i.src));
      expect(srcs).toEqual(["d/x.excalidraw.files/image-1.png", "d/x.excalidraw.files/image-2.png", "d/x.excalidraw.files/image-1.png"]);
    });

    it("converts the same elements to the same page, whatever the drawing around them", () => {
      expect(elementsToInk([shape({ type: "rectangle" })])).toEqual(elementsToInk([shape({ type: "rectangle" })]));
    });
  });
});
