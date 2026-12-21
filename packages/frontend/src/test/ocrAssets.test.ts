import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OCR_ASSETS_PATH } from "../lib/pdf/ocrEngine";
import { OCR_VERSION, ocrAssetFiles } from "../../scripts/ocrAssets.mjs";

// The text recognition files are served by our own site (scripts/ocrAssets.mjs) at the path the app asks for (lib/pdf/ocrEngine.ts):
// the same version on both sides (an upgrade of tesseract.js renames the folder, so no device meets an old cached file), every file
// installed, and no third-party address anywhere in what the app asks for.

describe("the recognition files the app asks for are the ones the site serves", () => {
  it("one version on both sides: the installed tesseract.js", () => {
    expect(OCR_ASSETS_PATH).toBe(`/ocr/${OCR_VERSION}`);
  });
  it("every file is installed, the engine's three builds and both languages, none of it named .gz", () => {
    const files = ocrAssetFiles();
    expect(Object.keys(files).sort()).toEqual([
      "core/tesseract-core-lstm.wasm.js", "core/tesseract-core-relaxedsimd-lstm.wasm.js", "core/tesseract-core-simd-lstm.wasm.js",
      "lang/chi_tra.traineddata", "lang/eng.traineddata", "worker.min.js",
    ]);
    for (const file of Object.values(files)) expect(existsSync(file), file).toBe(true);
  });
  it("the engine is told our own paths, never a CDN (negative control: the library's default is jsdelivr)", () => {
    const source = readFileSync(join(__dirname, "../lib/pdf/ocrEngine.ts"), "utf8");
    for (const option of ["workerPath", "corePath", "langPath"]) expect(source).toMatch(new RegExp(`${option}: \`\\$\\{at\\}`));
    expect(source).not.toMatch(/https?:\/\/(?!localhost)/);
    expect(source).toContain("workerBlobURL: false");
  });
});
