// The half of pdfRaster.ts that runs in the worker thread: PDFium (`@embedpdf/pdfium`, PDFium compiled to WebAssembly) and
// the fallback fonts it draws with. The code is a string (not a file): the source runs under tsx and vitest and the build
// under node, and a string needs no build step to be found by all three. String.raw: it holds regular expressions.
//
// Fallback fonts. PDFium draws nothing, and says nothing, for text whose font the file does not embed unless the host hands it
// a font. So the worker reads the page's text first (that works without any font), then answers PDFium's font requests
// (FPDF_SYSFONTINFO) from FALLBACK_FONTS by the script the request names, or else by the scripts in that text. A request for a Latin font is refused, so PDFium keeps its
// own built-in Latin faces rather than the Latin glyphs of a Chinese font.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** CJK as blocks of code points: radicals through the unified ideographs (kana, bopomofo and CJK punctuation lie between),
 *  compatibility ideographs, full-width forms and the supplementary planes. */
const CJK = String.raw`[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{3ffff}]`;

/** One row per writing system Onden can draw without an embedded font: how its text is recognised (`script`, a RegExp source;
 *  the `charset` PDFium asks for when the file names the system itself) and the font file of an npm package that draws it. A
 *  page whose request names none gets the row whose font has the most of the page's characters; on a tie, the earlier row.
 *  Another language is its font package (a dependency; also the Dockerfile's and desktop stage's kept files) and a row. */
const FALLBACK_FONTS = [
  { package: "@embedpdf/fonts-tc", file: "NotoSansHant-Regular.otf", charset: 136, script: CJK },
  { package: "@embedpdf/fonts-sc", file: "NotoSansHans-Regular.otf", charset: 134, script: CJK },
] as const;

type EngineFiles = { module: string; wasm: string; fonts: Array<{ path: string; charset: number; script: string }> };

/** Where the engine and its fonts are on this host; null where they cannot be found (the browser app). */
export function engineFiles(): EngineFiles | null {
  try {
    const { resolve } = createRequire(import.meta.url);
    const module = resolve("@embedpdf/pdfium");
    if (typeof module !== "string") return null;
    return {
      module,
      wasm: resolve("@embedpdf/pdfium/pdfium.wasm"),
      // A font package exports only its entry point (dist/…); the files are beside dist/.
      fonts: FALLBACK_FONTS.map((f) => ({ path: join(dirname(resolve(f.package)), "..", "fonts", f.file), charset: f.charset, script: f.script })),
    };
  } catch {
    return null;
  }
}

// Messages back: { ok: true, pageCount, width, height, pixels (RGBA), text } or { ok: false, code }.
// workerData: { files: EngineFiles, bytes, page (1-based; 0 = count only), maxEdge (0 = text only), maxMemory }.
export const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { files, bytes, page, maxEdge, maxMemory } = workerData;

// PDFium asks for more memory through this one method; refusing makes its allocation fail, which is an ordinary error.
const grow = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function (pages) {
  if (this.buffer.byteLength + pages * 65536 > maxMemory) throw new RangeError("page memory limit");
  return grow.call(this, pages);
};

const fail = (code) => parentPort.postMessage({ ok: false, code });

// Whether a font file has a glyph for a code point: its cmap's full-Unicode subtable (format 12).
function coverageOf(font) {
  for (let t = 0; t < font.readUInt16BE(4); t++) {
    const record = 12 + t * 16;
    if (font.toString("latin1", record, record + 4) !== "cmap") continue;
    const cmap = font.readUInt32BE(record + 8);
    for (let s = 0; s < font.readUInt16BE(cmap + 2); s++) {
      const sub = cmap + font.readUInt32BE(cmap + 8 + s * 8);
      if (font.readUInt16BE(sub) !== 12) continue;
      const groups = Array.from({ length: font.readUInt32BE(sub + 12) }, (_, g) => [font.readUInt32BE(sub + 16 + g * 12), font.readUInt32BE(sub + 20 + g * 12)]);
      return (code) => groups.some(([from, to]) => code >= from && code <= to);
    }
  }
  return () => false;
}

// Set when one of our own font files cannot be read: that is this host's fault, not the PDF's.
let fontMissing = false;

// Answers PDFium's requests for fonts the file does not carry, for a page that says text.
function installFallbackFonts(M, text) {
  const P = M.pdfium;
  const rows = files.fonts.map((f) => ({ ...f, pattern: new RegExp(f.script, "u"), data: null }));
  const load = (row) => {
    try { return (row.data ??= readFileSync(row.path)); } catch (error) { fontMissing = true; throw error; }
  };
  let best; // for a request that names no script: undefined until first asked

  const bestCoverage = () => {
    const matching = rows.filter((row) => row.pattern.test(text));
    if (matching.length < 2) return matching[0] ?? null;
    const wanted = [...new Set([...text].filter((c) => matching.some((row) => row.pattern.test(c))))];
    const scored = matching.map((row) => { const has = coverageOf(load(row)); return { row, n: wanted.filter((c) => has(c.codePointAt(0))).length }; });
    return scored.reduce((a, b) => (b.n > a.n ? b : a)).row;
  };
  // The face name is bytes of any encoding (a Big5 name is common): read as Latin-1, only to recognise the symbol fonts.
  const nameAt = (ptr) => (ptr ? Buffer.from(P.HEAPU8.subarray(ptr, P.HEAPU8.indexOf(0, ptr))).toString("latin1") : "");

  const mapFont = (_self, _weight, _italic, charset, _pitch, face) => {
    // 0 is a Latin (ANSI) request: PDFium's own faces draw those. Symbol fonts keep theirs too.
    if (charset === 0 || /symbol|dingbats|wingdings/i.test(nameAt(face))) return 0;
    let row = rows.find((r) => r.charset === charset);
    if (!row) row = best === undefined ? (best = bestCoverage()) : best;
    return row ? rows.indexOf(row) + 1 : 0;
  };
  const fontData = (_self, handle, table, buffer, size) => {
    if (table !== 0) return 0; // 0 = only the whole file is offered
    const data = load(rows[handle - 1]);
    if (buffer && size >= data.length) P.HEAPU8.set(data, buffer);
    return data.length;
  };

  // FPDF_SYSFONTINFO: version, then eight callbacks (Release, EnumFonts, MapFont, GetFont, GetFontData, GetFaceName,
  // GetFontCharset, DeleteFont); the ones left null are optional.
  const info = P.wasmExports.malloc(36);
  P.HEAPU8.fill(0, info, info + 36);
  P.setValue(info, 1, "i32");
  P.setValue(info + 12, P.addFunction(mapFont, "iiiiiiii"), "i32");
  P.setValue(info + 20, P.addFunction(fontData, "iiiiii"), "i32");
  P.setValue(info + 28, P.addFunction((_self, handle) => rows[handle - 1].charset, "iii"), "i32");
  P.setValue(info + 32, P.addFunction(() => {}, "vii"), "i32");
  M.FPDF_SetSystemFontInfo(info);
}

function textOf(M, page) {
  const P = M.pdfium;
  const textPage = M.FPDFText_LoadPage(page);
  if (!textPage) return "";
  const count = Math.max(0, M.FPDFText_CountChars(textPage));
  const buffer = P.wasmExports.malloc((count + 1) * 2);
  let text = "";
  if (buffer && count) { M.FPDFText_GetText(textPage, 0, count, buffer); text = P.UTF16ToString(buffer); }
  if (buffer) P.wasmExports.free(buffer);
  M.FPDFText_ClosePage(textPage);
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000\ufffe\uffff]/g, "").trim();
}

// The page with its annotations (FPDF_ANNOT) and form fields (FFLDraw), on white, as RGBA.
function draw(M, doc, index) {
  const P = M.pdfium;
  const formInfo = M.PDFiumExt_OpenFormFillInfo();
  const form = M.PDFiumExt_InitFormFillEnvironment(doc, formInfo);
  const page = M.FPDF_LoadPage(doc, index);
  if (!page) throw new Error("page");
  if (form) M.FORM_OnAfterLoadPage(page, form);
  const w = Math.max(1, M.FPDF_GetPageWidthF(page)), h = Math.max(1, M.FPDF_GetPageHeightF(page));
  const scale = maxEdge / Math.max(w, h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const bitmap = M.FPDFBitmap_Create(width, height, 0);
  if (!bitmap) throw new Error("bitmap");
  M.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
  const flags = 0x01 | 0x10; // FPDF_ANNOT, FPDF_REVERSE_BYTE_ORDER (RGBA)
  M.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, flags);
  if (form) M.FPDF_FFLDraw(form, bitmap, page, 0, 0, width, height, 0, flags);
  const at = M.FPDFBitmap_GetBuffer(bitmap);
  const pixels = new Uint8Array(P.HEAPU8.slice(at, at + width * height * 4)); // the worker ends here: nothing is freed
  return { width, height, pixels };
}

(async () => {
  let M;
  try {
    // Its complaints are about the file, not the server: silenced.
    M = await require(files.module).init({ wasmBinary: readFileSync(files.wasm), print: () => {}, printErr: () => {} });
    M.PDFiumExt_Init();
  } catch { return fail("render_unavailable"); }
  try {
    const data = M.pdfium.wasmExports.malloc(bytes.length);
    if (!data) return fail("pdf_unreadable");
    M.pdfium.HEAPU8.set(bytes, data);
    const open = () => M.FPDF_LoadMemDocument(data, bytes.length, "");
    let doc = open();
    if (!doc) return fail("pdf_unreadable"); // damaged, or locked with a password
    const pageCount = M.FPDF_GetPageCount(doc);
    if (pageCount < 1) return fail("pdf_unreadable");
    if (page === 0) return parentPort.postMessage({ ok: true, pageCount, width: 0, height: 0, pixels: null, text: "" });
    if (page < 1 || page > pageCount) return fail("page_out_of_range");

    const probe = M.FPDF_LoadPage(doc, page - 1);
    if (!probe) return fail("pdf_unreadable");
    const text = textOf(M, probe);
    M.FPDF_ClosePage(probe);
    if (!maxEdge) return parentPort.postMessage({ ok: true, pageCount, width: 0, height: 0, pixels: null, text });
    // PDFium looks fonts up while it loads a page, and remembers a font it was refused: so the library starts over before
    // the fonts are offered.
    M.FPDF_CloseDocument(doc);
    M.FPDF_DestroyLibrary();
    M.PDFiumExt_Init();
    installFallbackFonts(M, text);
    doc = open();
    const drawn = draw(M, doc, page - 1);
    parentPort.postMessage({ ok: true, pageCount, ...drawn, text }, [drawn.pixels.buffer]);
  } catch { fail(fontMissing ? "render_unavailable" : "pdf_unreadable"); }
})();
`;
