// A page whose small formula hides an enormous 1-bit mask took seconds and hundreds of MB, and the pages beside it waited:
// pdf.js expanded the mask to RGBA at full size. patches/pdfjs-dist+*.patch shrinks such a layer first. Every PDF here is
// made in code (helpers/hugeMaskPdf.mjs) and decoded in a process of its own, by our worker and by pdf.js's own.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formulaImage, imagePdf, noise, strokeBits } from "./helpers/hugeMaskPdf.mjs";

const frontend = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OURS = join(frontend, "public/pdf.worker.min.mjs");
const UPSTREAM = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "legacy/build/pdf.worker.min.mjs");

interface Decoded { ms: number; peakMB: number; width: number; height: number; kind: number; digest: string; gray: number }
const decode = (worker: string, pdf: Uint8Array, ...mode: "browser-canvas"[]): Decoded[] =>
  JSON.parse(execFileSync(process.execPath, [join(frontend, "src/test/helpers/pdfImageProbe.mjs"), worker, ...mode], { cwd: frontend, input: pdf, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] })) as Decoded[];

describe("a huge 1-bit layer in a PDF", () => {
  it("is shrunk before it becomes RGBA: a fraction of the memory, still wide enough for 5× zoom", () => {
    const pdf = imagePdf([formulaImage()]) as Uint8Array;
    const [ours] = decode(OURS, pdf);
    const [upstream] = decode(UPSTREAM, pdf);
    console.log(`formula page: ours ${ours!.ms} ms, +${ours!.peakMB} MB, ${ours!.width}×${ours!.height}; pdf.js ${upstream!.ms} ms, +${upstream!.peakMB} MB`);
    expect(upstream!.width).toBe(18000);
    expect(ours!.width * ours!.height).toBeLessThanOrEqual(8_700_000);
    // Drawn 300 of 360 points wide, on a page canvas of at most 2^24 pixels (4729 wide at 4:3): 3942 pixels wide at most.
    expect(ours!.width).toBeGreaterThanOrEqual(3942);
    // A quarter at most, with room for what else a process allocates from one run to the next.
    expect(ours!.peakMB).toBeLessThan(upstream!.peakMB / 4);
  }, 120_000);

  it("leaves every other image exactly as pdf.js makes it", () => {
    const rgb = { width: 640, height: 480, space: "DeviceRGB", bits: 8, data: noise(640 * 480 * 3) };
    const gray = { width: 900, height: 700, space: "DeviceGray", bits: 8, data: noise(900 * 700) };
    const pdf = imagePdf([
      rgb,
      { ...rgb, smask: gray },
      gray,
      { width: 1700, height: 2200, space: "DeviceGray", bits: 1, data: strokeBits(1700, 2200) },
      // Exactly 2^23 pixels: the largest layer that is left alone.
      formulaImage(4096, 2048),
      // Huge, but 8 bits a pixel: a photograph's mask, not ours to touch.
      { ...rgb, smask: { width: 4200, height: 4200, space: "DeviceGray", bits: 8, data: Buffer.alloc(4200 * 4200, 0x80) } },
    ]) as Uint8Array;
    const pixels = (worker: string) => decode(worker, pdf).map(({ width, height, kind, digest }) => ({ width, height, kind, digest }));
    expect(pixels(OURS)).toEqual(pixels(UPSTREAM));
  }, 120_000);

  it("shrinks a huge 1-bit picture that has no mask too", () => {
    const [ours] = decode(OURS, imagePdf([{ width: 9000, height: 9000, space: "DeviceGray", bits: 1, data: strokeBits(9000, 9000) }]) as Uint8Array);
    expect([ours!.width, ours!.height]).toEqual([2949, 2949]);
  }, 120_000);

  it("shrinks a 600 dpi scan only as far as the limit: not by a whole number", () => {
    const [ours] = decode(OURS, imagePdf([{ width: 5100, height: 6600, space: "DeviceGray", bits: 1, data: strokeBits(5100, 6600) }]) as Uint8Array);
    // Half as much again as the 1700 that dividing by the next whole number gave.
    expect(ours!.width).toBeGreaterThanOrEqual(2540);
    expect(ours!.width * ours!.height).toBeLessThanOrEqual(8_700_000);
  }, 120_000);

  // The mask has to shrink along one side and grow along the other; the picture under it is never made smaller.
  it.each([
    { base: [100, 8000], mask: [20000, 1000] },
    { base: [8000, 100], mask: [1000, 20000] },
  ])("looks as pdf.js draws it when a $mask mask lies over a $base picture", ({ base, mask }) => {
    const [baseWidth, baseHeight] = base as [number, number];
    const [width, height] = mask as [number, number];
    // Only the top left quarter is opaque, so a column or row taken from the wrong place changes the gray.
    const rowBytes = (width + 7) >> 3;
    const data = Buffer.alloc(rowBytes * height);
    for (let y = 0; y < height / 2; y++) data.fill(0xff, y * rowBytes, y * rowBytes + (width >> 4));
    const pdf = imagePdf([{
      width: baseWidth, height: baseHeight, space: "DeviceRGB", bits: 8, data: Buffer.alloc(baseWidth * baseHeight * 3, 0x20),
      smask: { width, height, space: "DeviceGray", bits: 1, data },
    }]) as Uint8Array;
    const [ours] = decode(OURS, pdf);
    const [upstream] = decode(UPSTREAM, pdf);
    expect(Math.abs(upstream!.gray - 199)).toBeLessThanOrEqual(1);
    expect(Math.abs(ours!.gray - upstream!.gray)).toBeLessThanOrEqual(1);
    expect(ours!.width).toBeGreaterThanOrEqual(baseWidth);
    expect(ours!.height).toBeGreaterThanOrEqual(baseHeight);
    expect(ours!.width * ours!.height).toBeLessThanOrEqual(8_700_000);
  }, 120_000);

  it("resizes a shrunk picture that is still longer than a canvas side", () => {
    const [ours] = decode(OURS, imagePdf([{ width: 50000, height: 400, space: "DeviceGray", bits: 1, data: strokeBits(50000, 400) }]) as Uint8Array, "browser-canvas");
    expect(ours!.width).toBeLessThanOrEqual(16384);
    expect(ours!.width).toBeGreaterThan(4096);
  }, 120_000);
});
