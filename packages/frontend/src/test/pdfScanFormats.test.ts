// A CCITT, JBIG2 or JPEG 2000 page (most scans) was blank in the app: pdf.js 6 decodes them with WebAssembly files it
// fetches from where getDocument says, and nothing said so or shipped them.
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openPdf, type PdfJsCore } from "../lib/pdf/pdfjs";
import { drawPdfPage } from "../lib/pdf/drawPage";
import { PDFJS_VERSION, pdfjsAssetFiles } from "../../scripts/pdfjsAssets.mjs";
import { SCAN_KINDS, scanPdf, unembeddedChinesePdf } from "./helpers/scanPdf.mjs";
import { findUses, sourceFiles } from "./guards/sources";

const frontend = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const decode = (folder: "served" | "bare", pdf: Uint8Array = scanPdf(SCAN_KINDS)) =>
  JSON.parse(execFileSync(process.execPath, [join(frontend, "src/test/helpers/scanPdfProbe.mjs"), join(frontend, "public/pdf.worker.min.mjs"), folder],
    { cwd: frontend, input: pdf, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] })) as { text?: string; pictures: boolean[] }[];

describe("scanned pages", () => {
  it("are decoded when pdf.js is told where its files are", () => {
    expect(decode("served")).toEqual(SCAN_KINDS.map(() => ({ pictures: [true] })));
  }, 60_000);

  it("hand every picture that fails over as null, stencil masks too, so the page can say so", () => {
    expect(decode("bare")).toEqual(SCAN_KINDS.map(() => ({ pictures: [false] })));
  }, 60_000);

  it("reads Chinese in a font the file does not carry, once told where the character maps are", () => {
    const pdf = unembeddedChinesePdf("作業系統");
    expect(decode("bare", pdf)[0]!.text).toBeUndefined();
    expect(decode("served", pdf)[0]!.text).toBe("作業系統");
  }, 60_000);

  it("openPdf points pdf.js at the folders the build serves, for the library's version", () => {
    const getDocument = vi.fn();
    openPdf({ version: PDFJS_VERSION, getDocument } as unknown as PdfJsCore, "/api/media/1");
    const options = getDocument.mock.calls[0]![0] as Record<string, string>;
    expect(options).toMatchObject({ url: "/api/media/1", cMapPacked: true, useWorkerFetch: false });
    const served = Object.keys(pdfjsAssetFiles()).map((path) => `/pdfjs/${PDFJS_VERSION}/${path}`);
    for (const file of ["jbig2.wasm", "openjpeg.wasm"]) expect(served).toContain(`${options.wasmUrl}${file}`);
    expect(served).toContain(`${options.cMapUrl}UniCNS-UCS2-H.bcmap`);
  });

  it("nothing else opens a PDF", () => {
    expect(findUses(sourceFiles("."), /\.getDocument\(/, ["lib/pdf/pdfjs.ts"])).toEqual([]);
  });

  it("nothing else lets go of a page (a draw being made of it would lose what it could not show)", () => {
    expect(findUses(sourceFiles("."), /page\??\.cleanup\(\)/, ["lib/pdf/drawPage.ts"])).toEqual([]);
  });

  it("says a page has an unshown picture only when one of its own is null", async () => {
    const unshown = async (objs: [string, unknown][]) => {
      const page = { render: () => ({ promise: Promise.resolve() }), objs, commonObjs: [["g_d0_f1", null]] };
      return (await drawPdfPage(page as never, {} as never).promise).unshown;
    };
    expect(await unshown([["img_p0_1", { width: 1 }]])).toBe(false);
    expect(await unshown([["img_p0_1", null]])).toBe(true);
    expect(await unshown([["mask_p0_1", null]])).toBe(true);
    expect(await unshown([["font_g_d0_img_p0_1", { width: 1 }]])).toBe(false);
  });
});
