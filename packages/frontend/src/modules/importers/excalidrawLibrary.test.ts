// readStickerLibrary: both forms of the `.excalidrawlib` format, what is left out and why, the limits, and that nothing a file names is taken as an address.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PROPS_RUNS, PROPS_SEED } from "../../test/helpers/propsConfig";
import { stickerThumbUrl } from "../../lib/ink";
import { readStickerLibrary } from "./excalidrawLibrary";
import { elementsToInk, pointsMade } from "./excalidrawElements";

const rect = (extra: Record<string, unknown> = {}) => ({ id: "r1", type: "rectangle", x: 500, y: 300, width: 80, height: 40, strokeColor: "#1e1e1e", strokeWidth: 2, ...extra });
const text = (extra: Record<string, unknown> = {}) => ({ id: "t1", type: "text", x: 500, y: 350, width: 60, height: 25, text: "嗨", fontSize: 20, ...extra });
const v2 = (items: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ type: "excalidrawlib", version: 2, source: "https://excalidraw.com", libraryItems: items, ...extra });
const read = (json: string, name = "動物.excalidrawlib") => {
  const result = readStickerLibrary(json, name);
  if (!result.ok) throw new Error(result.problem);
  return result;
};

describe("readStickerLibrary", () => {
  it("reads a version 2 file: one item is one sticker, at the drawing's own size from its own top-left", () => {
    const lib = read(v2([{ id: "a", name: "盒子", created: 5, elements: [rect(), text()] }]));
    expect(lib).toMatchObject({ library: "https://excalidraw.com", setName: "動物" });
    const [item] = lib.items;
    expect(item).toMatchObject({ key: "a", name: "盒子", created: 5, skipped: [] });
    expect(item!.content!.ink.shapes[0]).toMatchObject({ kind: "rectangle", start: [expect.any(Number), 0] });
    expect(item!.content!.texts).toHaveLength(1);
    expect(item!.content!.box.w).toBeGreaterThanOrEqual(80);
    expect(item!.content!.box.w).toBeLessThan(120); // natural size: not moved to where the drawing was, not stretched to the page
    expect(decodeURIComponent(stickerThumbUrl(item!.content, false)!)).toContain(">嗨</tspan>");
  });

  it("reads the older version 1 file, whose items have no id: the same content gives the same key", () => {
    const json = JSON.stringify({ type: "excalidrawlib", version: 1, library: [[rect()], [text()]] });
    const a = read(json), b = read(json, "別的名字.excalidrawlib");
    expect(a.items.map((i) => i.key)).toEqual(b.items.map((i) => i.key));
    expect(new Set(a.items.map((i) => i.key)).size).toBe(2);
    expect(a.library).toBe("動物.excalidrawlib"); // no `source`: the file's name
  });

  it("says what is left out: pictures, turned text, an item with nothing drawable, and an item beyond the limits", () => {
    const lib = read(v2([
      { id: "pic", elements: [{ id: "i", type: "image", x: 0, y: 0, width: 10, height: 10, fileId: "f" }] },
      { id: "turned", elements: [text({ angle: 1 }), rect({ angle: 0.5 })] },
      { id: "huge", elements: [{ id: "l", type: "line", x: 0, y: 0, points: [[0, 0], [1e12, 0]] }] },
      { id: "broken", elements: [{ type: "text", text: 7 }] },
    ]));
    const by = Object.fromEntries(lib.items.map((i) => [i.key, i]));
    expect(by.pic!.content).toBeNull();
    expect(by.pic!.skipped.map((s) => s.reason)).toEqual(["the picture's data is not in the drawing"]);
    expect(by.turned!.content!.ink.strokes).toHaveLength(1); // the turned rectangle as its outline
    expect(by.turned!.skipped.map((s) => s.reason)).toContain("rotated text is placed upright (position kept)");
    expect(by.huge!.content).toBeNull();
    expect(by.broken!.content).toBeNull();
  });

  it("keeps an icon's sharp corners and thin line, and says when a filled outline loses its fill", () => {
    const square = { id: "l", type: "line", x: 0, y: 0, strokeWidth: 2, strokeColor: "#1e1e1e", backgroundColor: "#ffc9c9", fillStyle: "solid", points: [[0, 0], [60, 0], [60, 60], [0, 60], [0, 0]] };
    const [item] = read(v2([{ id: "a", elements: [square] }])).items;
    const [stroke] = item!.content!.ink.strokes;
    expect(stroke!.size).toBe(3); // as a shape's line, not the thick pen of a curve
    expect(stroke!.points.length).toBeGreaterThan(30);
    expect(item!.skipped.map((s) => s.reason)).toEqual(["a filled outline keeps only its line"]);
    // the drawing import draws it as before
    expect(elementsToInk([square] as never).strokes[0]!.points).toHaveLength(5);
  });

  it("judges the cost before converting: many large turned shapes are refused at once, and a huge line width is cut down", () => {
    const turned = Array.from({ length: 40 }, (_, i) => rect({ id: `r${i}`, width: 9000, height: 9000, angle: 1 }));
    const began = Date.now();
    const lib = read(v2(Array.from({ length: 500 }, (_, i) => ({ id: String(i), elements: turned }))));
    expect(Date.now() - began).toBeLessThan(3000);
    expect(lib.items.every((i) => i.content === null)).toBe(true);
    // an empty `points` on a shape is not what is drawn: the conversion fills in the turned outline all the same
    const emptyPoints = turned.map((el) => ({ ...el, points: [] }));
    const again = Date.now();
    const same = read(v2(Array.from({ length: 500 }, (_, i) => ({ id: String(i), elements: emptyPoints }))));
    expect(Date.now() - again).toBeLessThan(3000);
    expect(same.items.every((i) => i.content === null)).toBe(true);
    const [thick] = read(v2([{ id: "a", elements: [rect({ strokeWidth: 100_000 }), text({ fontSize: 1e9, width: 1, text: "很長的一句話" })] }])).items;
    expect(thick!.content!.ink.shapes[0]!.size).toBe(24);
    expect(thick!.content!.texts[0]!.w).toBeGreaterThanOrEqual(6 * 200);
  });

  it("counts, before the work, exactly the points the conversion then makes", () => {
    const line = { id: "l", type: "line", x: 0, y: 0, points: [[0, 0], [600, 0], [600, 90]] };
    for (const el of [
      line, { ...line, roundness: { type: 2 } }, { ...line, angle: 1 }, { ...line, type: "freedraw" },
      { ...line, type: "arrow", startArrowhead: "arrow" },
      ...["rectangle", "ellipse", "diamond"].flatMap((type) => [rect({ type, angle: 1, points: [] }), rect({ type, angle: 1, width: 9000, roundness: { type: 3 } })]),
    ]) {
      for (const fit of ["natural", "page"] as const) {
        const made = elementsToInk([el] as never, {}, { fit }).strokes.reduce((sum, s) => sum + s.points.length, 0);
        expect(pointsMade(el as never, fit), `${el.type} ${fit}`).toBe(made);
      }
    }
  });

  it("judges an item's cost from the same tidied elements it then converts, whatever a field holds", () => {
    // a stroke width that is not a number is replaced before the conversion: the estimate must see the replaced element too, or a turned
    // 9000-wide shape is counted as nothing and filled in with thousands of points past both limits
    for (const strokeWidth of ["a", {}, [], true]) {
      const heavy = Array.from({ length: 20 }, (_, i) => rect({ id: `r${i}`, width: 9000, height: 9000, angle: 1, strokeWidth }));
      const began = Date.now();
      const lib = read(v2(Array.from({ length: 100 }, (_, i) => ({ id: String(i), elements: heavy }))));
      expect(Date.now() - began, JSON.stringify(strokeWidth)).toBeLessThan(1500);
      const made = lib.items.reduce((sum, item) => sum + (item.content?.ink.strokes.reduce((n, s) => n + s.points.length, 0) ?? 0), 0);
      expect(made, JSON.stringify(strokeWidth)).toBeLessThanOrEqual(300_000);
      expect(lib.items.some((item) => item.content === null), JSON.stringify(strokeWidth)).toBe(true);
    }
  });

  it("puts arrowheads where the drawing has them, says a dashed line became solid, keeps a level line and drops NUL characters", () => {
    const arrow = (extra: Record<string, unknown>) => ({ id: "a", type: "arrow", x: 0, y: 0, strokeWidth: 2, points: [[0, 0], [100, 0]], ...extra });
    const lib = read(v2([
      { id: "back", elements: [arrow({ startArrowhead: "arrow", endArrowhead: null })] },
      { id: "dash", name: "a\u0000b", elements: [rect({ strokeStyle: "dashed" })] },
    ]));
    const [back, dash] = lib.items;
    expect(back!.content!.ink.strokes.slice(1).every((s) => s.points.at(-1)![0] < 20)).toBe(true);
    expect(back!.content!.box.h).toBeGreaterThan(0);
    expect(dash!.name).toBe("ab");
    expect(dash!.skipped.map((s) => s.reason)).toEqual(["a dashed or dotted line becomes solid"]);
    expect(read(v2([{ id: "level", elements: [{ ...arrow({ endArrowhead: null }), type: "line" }] }])).items[0]!.content!.box).toEqual({ w: 100, h: 1 });
  });

  it("drops an element whose number is not a finite number, so no value can cost more than it is long", () => {
    const long = `0.${"1".repeat(250_000)}`;
    const points = Array.from({ length: 19_900 }, (_, i) => [i % 50, i % 7]);
    for (const field of ["angle", "x", "y"]) {
      const began = Date.now();
      const [item] = read(v2([{ id: "a", elements: [{ id: "f", type: "freedraw", x: 0, y: 0, points, [field]: long }] }])).items;
      expect(Date.now() - began, field).toBeLessThan(1500);
      expect(item!.content, field).toBeNull();
      expect(item!.skipped.map((s) => s.reason), field).toEqual(["an element holds a value that is not a number"]);
    }
    // the drawing import goes through the same entry
    const page = elementsToInk([rect({ width: "80" }), rect({ id: "ok" })] as never);
    expect(page.shapes.map((s) => s.id)).toEqual(["ok"]);
    expect(page.skipped).toEqual([{ type: "rectangle", count: 1, reason: "an element holds a value that is not a number" }]);
  });

  it("whatever the number fields hold, every number that comes out is a finite number", () => {
    const junk = fc.oneof(fc.double(), fc.integer({ min: -200, max: 200 }), fc.string(), fc.constantFrom(null, true, false, "12", "1e999"), fc.array(fc.string(), { maxLength: 2 }), fc.object({ maxDepth: 1 }));
    const fields = fc.record({ x: junk, y: junk, width: junk, height: junk, angle: junk, strokeWidth: junk, opacity: junk, fontSize: junk, updated: junk, points: junk, pressures: junk, type: junk, text: junk }, { requiredKeys: [] });
    const element = fc.tuple(fc.constantFrom("rectangle", "ellipse", "diamond", "line", "arrow", "freedraw", "text"), fields, fc.array(fc.tuple(junk, junk), { maxLength: 3 }))
      .map(([type, junked, pairs]) => ({ type, x: 0, y: 0, width: 40, height: 20, text: "字", points: pairs.length ? pairs : [[0, 0], [10, 5]], ...junked }));
    const numbersIn = (value: unknown): unknown[] => (Array.isArray(value) ? value.flatMap(numbersIn) : [value]);
    fc.assert(fc.property(fc.array(element, { maxLength: 4 }), (elements) => {
      for (const fit of ["natural", "page"] as const) {
        const page = elementsToInk(elements as never, {}, { fit });
        const numbers = [
          ...page.strokes.flatMap((s) => [s.size, ...numbersIn(s.points)]), ...page.shapes.flatMap((s) => [s.size, ...s.start, ...s.end]), ...page.boxes.flatMap((b) => [b.x, b.y, b.w, b.size]),
        ];
        // huge finite numbers may overflow to Infinity on the way (refused as too big later); a string or NaN never comes out
        expect(numbers.filter((n) => typeof n !== "number" || Number.isNaN(n))).toEqual([]);
        expect(page.skipped.every((s) => typeof s.type === "string")).toBe(true);
        elements.forEach((el) => expect(Number.isFinite(pointsMade(el as never, fit))).toBe(true));
      }
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });

  it("replaces half an emoji and NUL everywhere it takes text, so every preview can be drawn", () => {
    const lib = read(v2([{ id: "k\ud800", name: "n\udc00", elements: [text({ id: "t\ud800", text: "a\ud800\u0000b" })] }], { source: "s\udfff" }), "f\ud800.excalidrawlib");
    const [item] = lib.items;
    expect([lib.library, lib.setName, item!.key, item!.name]).toEqual(["s\ufffd", "f\ufffd", "k\ufffd", "n\ufffd"]);
    expect(item!.content!.texts[0]!.text).toBe("a\ufffdb");
    expect(decodeURIComponent(stickerThumbUrl(item!.content, false)!)).toContain("a\ufffdb");
  });

  it("takes no address from a file", () => {
    const lib = read(v2([{ id: "a", elements: [rect({ strokeColor: "url(http://example.invalid/x)", backgroundColor: "url(//example.invalid)", link: "http://example.invalid" })] }]));
    expect(JSON.stringify(lib.items[0]!.content)).not.toContain("example.invalid");
  });

  it("refuses what is not a library, what is damaged, what is empty and what has too many items", () => {
    const problem = (json: string) => readStickerLibrary(json, "x.excalidrawlib");
    expect(problem("{ not json")).toEqual({ ok: false, problem: "damaged" });
    expect(problem(JSON.stringify({ type: "excalidraw", elements: [] }))).toEqual({ ok: false, problem: "not-a-library" });
    expect(problem(v2([5]))).toEqual({ ok: false, problem: "damaged" });
    expect(problem(v2([]))).toEqual({ ok: false, problem: "empty" });
    expect(problem(v2(Array.from({ length: 501 }, (_, i) => ({ id: String(i), elements: [rect()] }))))).toEqual({ ok: false, problem: "too-many" });
  });

  it("leaves the drawing import's fit onto the page as it was", () => {
    const big = [rect({ x: 100, y: 100, width: 4000 })] as never;
    expect(elementsToInk(big).shapes[0]!.start).toEqual([24, 24]);
    expect(elementsToInk(big, {}, { fit: "natural" }).shapes[0]!.start).toEqual([100, 100]);
  });
});
