// A sticker's strokes, shapes and text boxes ARE the handwriting page's records (docs/architecture/proposals/stickers-2026-12-06.md §1.3): the same
// fields, read by the same readers. This guard fails when sticker.ts grows a reader of its own, or when its types drift from InkStroke / InkShape /
// PageTextBox. Each check has a negative control below it: the rule run on a copy that breaks it must fail.
import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { asShape, asStroke, type InkShape, type InkStroke } from "../../inkFormat.js";
import { readTextBoxFields, type PageTextBox } from "../../pageText.js";
import { decodeSticker, type StickerContent } from "../../sticker.js";

const SOURCE = readFileSync(new URL("../../sticker.ts", import.meta.url), "utf8");

/** The ways a module could read a stroke, shape or text box itself instead of calling the shared readers. Empty: it calls them. */
export function ownReaders(text: string): string[] {
  const out: string[] = [];
  for (const shared of ["asStroke", "asShape", "readTextBoxFields"]) if (!new RegExp(`\\b${shared}\\b`).test(text)) out.push(`does not call ${shared}`);
  // reading a stroke's points, a shape's corners or a box's alignment field by field is the shared readers' job
  if (/\.points\b|\.start\b|\.end\b|\.align\b/.test(text.replace(/\/\/.*$/gm, ""))) out.push("reads a record's fields itself");
  return out;
}

const STROKE: InkStroke & { later: string } = { id: "s", points: [[1, 2], [3, 4, 0.5]], color: "#123456", size: 3, toolId: "highlighter", later: "kept" };
const SHAPE: InkShape & { later: string } = { id: "h", kind: "ellipse", start: [0, 1], end: [5, 6], color: "#123456", size: 2, fill: "solid", later: "kept" };
const TEXT = { x: 1, y: 2, w: 300, text: "a", size: 16, color: "#abc", align: "center" as const, later: "kept" };

describe("sticker records are the page's records", () => {
  it("the types are InkStroke, InkShape and PageTextBox without id and edit time", () => {
    expectTypeOf<StickerContent["ink"]["strokes"][number]>().toEqualTypeOf<InkStroke>();
    expectTypeOf<StickerContent["ink"]["shapes"][number]>().toEqualTypeOf<InkShape>();
    expectTypeOf<StickerContent["texts"][number]>().toEqualTypeOf<Omit<PageTextBox, "id" | "updated_at">>();
  });

  it("decoding gives exactly what the shared readers give, field for field", () => {
    const raw = { v: 1, box: { w: 1, h: 1 }, ink: { strokes: [STROKE, { id: "x" }], shapes: [SHAPE, { kind: "line" }] }, texts: [TEXT, { w: "wide" }], images: [] };
    const decoded = decodeSticker(raw)!;
    expect(decoded.ink.strokes).toEqual([STROKE, { id: "x" }].map(asStroke).filter(Boolean));
    expect(decoded.ink.shapes).toEqual([SHAPE, { kind: "line" }].map(asShape).filter(Boolean));
    expect(decoded.texts).toEqual([TEXT, { w: "wide" }].map((t) => readTextBoxFields(t)));
    expect(Object.keys(decoded.ink.strokes[0]!).sort()).toEqual(Object.keys(STROKE).sort());
    expect(Object.keys(decoded.texts[0]!).sort()).toEqual(Object.keys(TEXT).sort());
  });

  it("sticker.ts reads records only through the shared readers", () => {
    expect(ownReaders(SOURCE)).toEqual([]);
  });

  it("negative control: a sticker module with a reader of its own fails", () => {
    const own = SOURCE.replace(/\basStroke\b/g, "readMyStroke") + "\nfunction readMyStroke(v) { return v.points ? v : null; }\n";
    expect(ownReaders(own)).toEqual(["does not call asStroke", "reads a record's fields itself"]);
  });
});
