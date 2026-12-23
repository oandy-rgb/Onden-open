// Drawing a PDF page (services/pdfRaster.ts): what has to appear in the picture, looked for as ink in the place where it
// belongs, on PDFs written by helpers/smallPdf.ts. A font the file does not embed draws nothing at all when no font is
// supplied for it, so "there is ink in this character's cell" is what says the fallback fonts work.

import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { PdfRasterError, pdfPageCount, pdfPageTextLayer, rasterizePdfPage } from "../services/pdfRaster.js";
import { engineFiles } from "../services/pdfRasterWorker.js";
import { annotatedPdf, hexCodes, lockedPdf, smallPdf, textPdf, type PdfFont } from "./helpers/smallPdf.js";

vi.mock("../services/pdfRasterWorker.js", async (original) => {
  const real = await original<typeof import("../services/pdfRasterWorker.js")>();
  return { ...real, engineFiles: vi.fn(real.engineFiles) };
});

/** Dark pixels in the rectangle (page points, top-left origin) of a page drawn at `scale` pixels a point. */
async function inkIn(png: Buffer, scale: number, x: number, y: number, w: number, h: number): Promise<number> {
  const raw = await sharp(png).extract({ left: x * scale, top: y * scale, width: w * scale, height: h * scale }).greyscale().raw().toBuffer();
  return raw.reduce((n, v) => n + (v < 128 ? 1 : 0), 0);
}
/** The ink of each of `count` 48 pt characters on a textPdf line whose baseline is at `y`. */
const cells = (png: Buffer, y: number, count: number) =>
  Promise.all(Array.from({ length: count }, (_, i) => inkIn(png, 2, 20 + 48 * i, 200 - y - 44, 48, 54)));
const draw = (bytes: Buffer) => rasterizePdfPage(bytes, 1, 800); // a textPdf page: 2 pixels a point
const failure = (work: Promise<unknown>) => work.then(() => null, (e: PdfRasterError) => e.code);

const composite = (base: string, encoding: string, ordering: string, toUnicode?: string): PdfFont => ({ kind: "composite", base, encoding, ordering, toUnicode });
const helvetica: PdfFont = { kind: "named", base: "Helvetica" };
/** 標楷體 in Big5 bytes, as a file made on a Traditional Chinese Windows names it. */
const BIG5_NAME = "#bc#d0#b7#a2#c5#e9";

describe("a PDF page with text whose font is not in the file", () => {
  const cases: Array<[string, string, PdfFont, string]> = [
    ["Big5 codes and a Big5 font name", "中文", composite(BIG5_NAME, "ETen-B5-H", "CNS1"), "a4a4a4e5"],
    ["UniCNS", "繁體中文", composite("MingLiU", "UniCNS-UCS2-H", "CNS1"), hexCodes.utf16("繁體中文")],
    ["Identity-H with ToUnicode, a name nobody knows", "繁體中文", composite("ABCDEF+Unknown", "Identity-H", "Identity", "繁體中文"), hexCodes.counted("繁體中文")],
    // 简 and 线 are not in the Traditional Chinese font: these two need the Simplified one.
    ["UniGB, Simplified", "简线中文", composite("SimSun", "UniGB-UCS2-H", "GB1"), hexCodes.utf16("简线中文")],
    ["Identity-H with ToUnicode, Simplified", "简线中文", composite("Whatever", "Identity-H", "Identity", "简线中文"), hexCodes.counted("简线中文")],
  ];
  it.each(cases)("draws every character: %s", async (_name, text, font, hex) => {
    const page = await draw(textPdf([{ y: 120, font, hex }]));
    expect(page.text).toBe(text);
    for (const [i, ink] of (await cells(page.png, 120, [...text].length)).entries()) expect(ink, `ink of ${[...text][i]}`).toBeGreaterThan(100);
  });

  it("draws Latin text, named Helvetica or not", async () => {
    for (const base of ["Helvetica", "Calibri"]) {
      const page = await draw(textPdf([{ y: 120, font: { kind: "named", base }, hex: hexCodes.latin("Hello") }]));
      expect([base, page.text]).toEqual([base, "Hello"]);
      expect(await inkIn(page.png, 2, 20, 30, 120, 60), base).toBeGreaterThan(500);
    }
  });

  it("keeps the built-in Latin face on a page that also has Chinese", async () => {
    const latin = { y: 120, font: helvetica, hex: hexCodes.latin("Hello") };
    const alone = await draw(textPdf([latin]));
    const mixed = await draw(textPdf([latin, { y: 40, font: composite("MingLiU", "UniCNS-UCS2-H", "CNS1"), hex: hexCodes.utf16("中文") }]));
    const top = (png: Buffer) => sharp(png).extract({ left: 0, top: 0, width: 800, height: 200 }).raw().toBuffer();
    expect((await top(mixed.png)).equals(await top(alone.png))).toBe(true);
    for (const ink of await cells(mixed.png, 40, 2)) expect(ink).toBeGreaterThan(100);
  });

  it("draws text with the font the file carries", async () => {
    // The Hant font stands in for "some embedded OpenType font": its Latin letters are not the built-in Helvetica's.
    const require = createRequire(import.meta.url);
    const program = readFileSync(join(dirname(require.resolve("@embedpdf/fonts-tc")), "..", "fonts", "NotoSansHant-Regular.otf"));
    const hex = hexCodes.latin("Hello");
    const embedded = await draw(textPdf([{ y: 120, font: { kind: "embedded", program }, hex }]));
    const substituted = await draw(textPdf([{ y: 120, font: helvetica, hex }]));
    expect(embedded.text).toBe("Hello");
    expect(await inkIn(embedded.png, 2, 20, 30, 120, 60)).toBeGreaterThan(500);
    expect(embedded.png.equals(substituted.png)).toBe(false);
  });
});

describe("a PDF page's other content and its limits", () => {
  it("uses only font files the image and the desktop app keep (the Regular ones)", () => {
    for (const { path } of engineFiles()!.fonts) expect(existsSync(path) && path.endsWith("-Regular.otf"), path).toBe(true);
  });

  it("draws annotations and form fields, the stored appearance and the one made from the value", async () => {
    const page = await rasterizePdfPage(annotatedPdf(), 1, 800); // 300 × 400 points at 2 pixels a point
    expect(await inkIn(page.png, 2, 60, 60, 80, 80), "the square annotation").toBe(160 * 160);
    expect(await inkIn(page.png, 2, 50, 210, 200, 40), "the field with its appearance").toBeGreaterThan(500);
    expect(await inkIn(page.png, 2, 50, 310, 200, 40), "the field with only its value").toBeGreaterThan(500);
  });

  it("says why there is no picture: a damaged file, a password, a page past the end", async () => {
    for (const work of [() => draw(smallPdf(0)), () => pdfPageCount(smallPdf(0)), () => draw(lockedPdf()), () => pdfPageCount(lockedPdf())]) {
      expect(await failure(work())).toBe("pdf_unreadable");
    }
    expect(await failure(rasterizePdfPage(smallPdf(2), 3, 800))).toBe("page_out_of_range");
    expect(await failure(pdfPageTextLayer(smallPdf(2), 3))).toBe("page_out_of_range");
    expect(await pdfPageCount(smallPdf(2))).toBe(2);
  });

  it("says the picture is unavailable, not that the PDF is broken, when a font file of ours cannot be read", async () => {
    const files = engineFiles()!;
    const chinese = textPdf([{ y: 120, font: composite("MingLiU", "UniCNS-UCS2-H", "CNS1"), hex: hexCodes.utf16("中文") }]);
    vi.mocked(engineFiles).mockReturnValueOnce({ ...files, fonts: files.fonts.map((f) => ({ ...f, path: `${f.path}.gone` })) });
    expect(await failure(draw(chinese))).toBe("render_unavailable");
    expect((await draw(chinese)).text).toBe("中文");
  });

  it("stops a page that takes too long, and the next one is drawn as usual", async () => {
    expect(await failure(rasterizePdfPage(smallPdf(1), 1, 800, { timeoutMs: 1 }))).toBe("render_timeout");
    expect((await rasterizePdfPage(smallPdf(1), 1, 800)).height).toBe(800);
  });

  it("holds the engine's memory to the limit: a page that needs more is refused, and drawn without it", async () => {
    // 6000 px is a bitmap of about 110 MB, far past what the engine starts with: it has to ask for more.
    expect(await failure(rasterizePdfPage(smallPdf(1), 1, 6000, { maxMemory: 64 * 1024 * 1024 }))).toBe("pdf_unreadable");
    expect((await rasterizePdfPage(smallPdf(1), 1, 6000)).height).toBe(6000);
  });
});
