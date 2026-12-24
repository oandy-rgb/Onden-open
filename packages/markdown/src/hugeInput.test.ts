// A note near the size limit (2,000,000 characters) holds hundreds of thousands of lines. Code that
// spreads one item per line into a call throws "Maximum call stack size exceeded" there.

import { describe, expect, it } from "vitest";
import { pdfTextAsBody, pdfTextFromUploadBody } from "./notePages.js";
import { recordFrame } from "./pdfLegacyInk.js";
import { remarkSoftBreaks } from "./remarkSoftBreaks.js";
import { expandSteps } from "./stepsBlocks.js";

const LINES = 200_000;
const plain = "ab\n".repeat(LINES);

describe("very large input", () => {
  it("writes out a steps block that follows many lines", () => {
    const steps = "```steps\n## one\nbody\n```\n";
    expect(expandSteps(`${plain}${steps}${plain}`).length).toBeGreaterThan(plain.length * 2);
  });

  it("breaks one paragraph of many lines into lines", () => {
    const paragraph = { type: "paragraph" as const, children: [{ type: "text" as const, value: plain }] };
    remarkSoftBreaks()({ type: "root", children: [paragraph] });
    expect(paragraph.children.filter((c) => (c.type as string) === "break").length).toBe(LINES);
  });

  it("finds the frame of a handwriting record with many points", () => {
    const points = Array.from({ length: LINES }, (_, i) => ({ x: i % 500, y: i % 700 }));
    expect(recordFrame({ content: { strokes: [{ points }] } } as never)).toEqual({ w: 499, h: 699 });
  });

  it("fences a PDF's text with very many runs of backticks", () => {
    const text = "`a ``` ".repeat(LINES);
    expect(pdfTextFromUploadBody(pdfTextAsBody(text))).toBe(text);
  });
});
