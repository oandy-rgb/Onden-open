// What measurePdfScroll.mjs and pdfScrollPicture.mjs share: a multi-page PDF made on the spot (no binary in the repo),
// a tablet-sized window, a PDF note opened in the browser app, and the in-page eyes that time "a sheet is on screen"
// against "its picture is there". Everything is emulation: Chromium at the Galaxy Tab S9's window and pixel ratio with
// the CPU slowed down; it is not the tablet, its GPU or its memory limits.
import { deflateSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { serve } from "../browser-app/serve.mjs";
import { READY_TEXT, playwright, waitSaved } from "../layout-audit/env.mjs";
import { fixedCase } from "../../../../scripts/lib/testSeed.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** Galaxy Tab S9, landscape, browser: about 1250 × 780 CSS px, 2.25 device pixels per CSS px, touch. */
export const TABLET = { viewport: { width: 1250, height: 780 }, deviceScaleFactor: 2.25, hasTouch: true, locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce" };

/** A phone: 390 CSS px wide, 2.75 device pixels per CSS px, touch. */
export const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.75, hasTouch: true, isMobile: true, locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce" };

/** The image-heavy page's picture is this many pixels square (noise, so it does not compress to nothing). */
const IMAGE_SIDE = 1600;

/** A PDF of `pages` Letter pages (`weight`: how much vector drawing on each, 1 = about 120 shapes): text and vector shapes on each, and a big picture on every `imageEvery`-th page
 *  (page 2, 2 + imageEvery, …). Built by hand: objects, an xref table, one content stream per page.
 *  `slides`: landscape 4:3 pages, as lecture slides are.
 *  `type3Fonts` > 0: the body text is made-up Chinese in that many small Type 3 fonts, two to four characters to a font, as a
 *  Chrome (Skia) export of a Chinese page comes out. */
export function makePdf({ pages, imageEvery = 0, weight = 1, type3Fonts = 0, slides = false }) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
  const catalog = add(null), pageTree = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let seed = fixedCase(12345, "the noise of the big picture: the same PDF every run, so the timings compare");
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  const noise = Buffer.alloc(IMAGE_SIDE * IMAGE_SIDE * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = rnd() >> 7 & 255;
  const image = imageEvery ? add(stream(`/Type /XObject /Subtype /Image /Width ${IMAGE_SIDE} /Height ${IMAGE_SIDE} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(noise, { level: 1 }))) : 0;
  const chinese = type3Fonts > 0 ? addType3Fonts(add, stream, type3Fonts) : null;
  const pageIds = [];
  for (let n = 1; n <= pages; n++) {
    const withImage = imageEvery > 0 && n >= 2 && (n - 2) % imageEvery === 0;
    let c = `BT /F1 24 Tf 60 730 Td (Page ${n}) Tj ET\n`;
    for (let line = 0; line < 38; line++) c += chinese ? chinese.line(n * 41 + line, 60, 700 - line * 16)
      : `BT /F1 11 Tf 60 ${700 - line * 16} Td (Line ${line + 1} of page ${n}: the quick brown fox jumps over the lazy dog) Tj ET\n`;
    for (let k = 0; k < 60 * weight; k++) {
      c += `${(k % 7) / 7} ${(k % 5) / 5} ${(k % 3) / 3} rg ${50 + (k * 37) % 480} ${60 + (k * 53) % 600} ${20 + k % 40} ${10 + k % 25} re f\n`;
      c += `0 0 0 RG ${50 + (k * 11) % 500} ${60 + (k * 29) % 600} m ${100 + (k * 17) % 450} ${100 + (k * 41) % 560} l S\n`;
    }
    if (withImage) c += "q 480 0 0 480 66 150 cm /Im1 Do Q\n";
    const content = add(stream("", Buffer.from(c, "latin1")));
    const xobjects = withImage ? `/XObject << /Im1 ${image} 0 R >>` : "";
    pageIds.push(add(`<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 ${slides ? "1024 768" : "612 792"}] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R ${chinese?.resources ?? ""} >> ${xobjects} >> >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pageTree} 0 R >>`;
  objects[pageTree - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pages} >>`;
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets = [];
  let length = parts[0].length;
  objects.forEach((body, i) => {
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"), Buffer.from("\nendobj\n", "latin1")]);
    offsets.push(length); length += chunk.length; parts.push(chunk);
  });
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${length}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** Made-up glyphs: `count` Type 3 fonts of 16 characters each (a few filled bars per glyph, a ToUnicode map to CJK). */
function addType3Fonts(add, stream, count) {
  const PER_FONT = 16, WIDTH = 1000;
  const hex = (n, digits = 2) => n.toString(16).padStart(digits, "0").toUpperCase();
  const ids = [];
  for (let f = 0; f < count; f++) {
    const procs = [], cmap = [];
    for (let g = 0; g < PER_FONT; g++) {
      let bars = `${WIDTH} 0 0 0 ${WIDTH} ${WIDTH} d1\n`;
      for (let k = 0; k < 5; k++) bars += `${80 + ((f + g * 3 + k) % 4) * 40} ${80 + k * 170} ${500 + ((f * 7 + g + k * 5) % 6) * 60} 70 re f\n`;
      procs.push(`/g${g} ${add(stream("", Buffer.from(bars, "latin1")))} 0 R`);
      cmap.push(`<${hex(g + 1)}> <${hex(0x4e00 + ((f * PER_FONT + g) % 3000), 4)}>`);
    }
    const unicode = add(stream("", Buffer.from(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T3 def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${PER_FONT} beginbfchar ${cmap.join(" ")} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`, "latin1")));
    const names = Array.from({ length: PER_FONT }, (_, g) => `/g${g}`).join(" ");
    ids.push(add(`<< /Type /Font /Subtype /Type3 /FontBBox [0 0 ${WIDTH} ${WIDTH}] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${procs.join(" ")} >> /Encoding << /Differences [1 ${names}] >> /FirstChar 1 /LastChar ${PER_FONT} /Widths [${Array(PER_FONT).fill(WIDTH).join(" ")}] /ToUnicode ${unicode} 0 R /Resources << >> >>`));
  }
  return {
    resources: ids.map((id, f) => `/T${f} ${id} 0 R`).join(" "),
    /** A line of 36 characters; which font each run of two to four is in depends on `seed`. */
    line(seed, x, y) {
      let c = `BT ${x} ${y} Td\n`;
      for (let at = 0, run = 0; at < 36; run++) {
        const font = (seed * 13 + run * 29) % count;
        const length = Math.min(36 - at, 2 + ((seed + run) % 3));
        const codes = Array.from({ length }, (_, i) => hex(1 + ((seed + at + i * 5) % PER_FONT))).join("");
        c += `/T${font} ${(10 + (font % 7) * 0.13).toFixed(2)} Tf <${codes}> Tj\n`;
        at += length;
      }
      return `${c}ET\n`;
    },
  };
}

/** Eyes inside the page, installed before the app's own scripts: a clock for each sheet's first moment on screen and for
 *  its picture (a canvas appearing in `.pdf-page-canvas`), the canvases pdf.js is given (created → shown = draw time),
 *  and the canvas pixels alive. Reads nothing from the app's own code, so it works on any build. */
export const EYES = `(() => {
  const now = () => performance.now();
  const eyes = { sheets: {}, canvases: new Set(), drawn: [], shownLog: [], released: 0, peakPixels: 0 };
  window.__eyes = eyes;
  window.__pdfTiming = { start: 0, events: [] }; // performance.now() counts from navigation, including the document request.
  const timingEvent = (name) => { if (!window.__pdfTiming.events.some((e) => e.name === name)) window.__pdfTiming.events.push({ name, t: Math.round(performance.now() - window.__pdfTiming.start) }); };
  const firstPage = new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => {
    if (n.nodeType !== 1) return;
    if (n.matches('.pagebook-scroll') || n.querySelector('.pagebook-scroll')) timingEvent("pagebook-mounted");
    if (n.matches?.('[data-pdf-page="1"]') || n.querySelector?.('[data-pdf-page="1"]')) timingEvent("page-sheet");
    if (n.tagName === "CANVAS" && r.target.classList?.contains("pdf-page-canvas") && r.target.closest('[data-pdf-page="1"]')) {
      timingEvent("page-picture");
      firstPage.disconnect();
    }
  })));
  firstPage.observe(document, { childList: true, subtree: true });
  const born = new WeakMap();
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = create.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === "canvas") born.set(el, now());
    return el;
  };
  const pixelsAlive = () => { let n = 0; for (const c of document.querySelectorAll(".pdf-page-canvas > canvas")) n += c.width * c.height; return n; };
  const sheetOf = (el) => el.closest("[data-pdf-page]")?.getAttribute("data-pdf-page");
  const sheet = (n) => (eyes.sheets[n] ??= { onScreen: [], pictureAt: [], pixels: 0, drawMs: null });
  const watch = () => {
    const scroller = document.querySelector(".pagebook-scroll");
    if (!scroller || eyes.watching === scroller) return false;
    eyes.watching = scroller;
    const seen = new Set();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = e.target.getAttribute("data-pdf-page");
        if (e.isIntersecting && !seen.has(n)) { seen.add(n); sheet(n).onScreen.push({ t: now(), had: !!e.target.querySelector(".pdf-page-canvas > canvas"), hadSharp: (() => { const c = e.target.querySelector(".pdf-page-canvas > canvas"); return !!c && c.width * c.height >= 0.9 * (eyes.sharpPixelsGuess ?? Infinity); })() }); }
        if (!e.isIntersecting) seen.delete(n);
      }
    }, { root: scroller, threshold: 0 });
    const hook = (bg) => { if (bg.__eyed) return; bg.__eyed = true; io.observe(bg); };
    for (const bg of document.querySelectorAll("[data-pdf-page]")) hook(bg);
    new MutationObserver((records) => {
      for (const r of records) {
        for (const added of r.addedNodes) {
          if (added.nodeType !== 1) continue;
          if (added.matches?.("[data-pdf-page]")) hook(added);
          for (const bg of added.querySelectorAll?.("[data-pdf-page]") ?? []) hook(bg);
          if (added.tagName === "CANVAS" && r.target.classList?.contains("pdf-page-canvas")) {
            const n = sheetOf(r.target), s = sheet(n);
            s.pictureAt.push(now()); s.pixels = added.width * added.height; (s.pics ??= []).push({ t: now(), pixels: s.pixels });
            // Once per canvas: a kept one put back on its sheet is not a draw.
            if (born.has(added)) { s.drawMs = now() - born.get(added); born.delete(added); eyes.drawn.push({ page: Number(n), ms: s.drawMs, pixels: s.pixels }); }
            eyes.peakPixels = Math.max(eyes.peakPixels, pixelsAlive());
          }
        }
        for (const gone of r.removedNodes) if (gone.tagName === "CANVAS" && r.target.classList?.contains("pdf-page-canvas")) eyes.released++;
      }
    }).observe(document.body, { childList: true, subtree: true });
    return true;
  };
  // Frame times (rAF to rAF) while eyes.frames is an array: what a stutter looks like from the page.
  let lastFrame = 0;
  const tick = (t) => { if (eyes.frames && lastFrame) eyes.frames.push(t - lastFrame); lastFrame = t; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  eyes.watch = watch;
  eyes.pixelsAlive = pixelsAlive;
  eyes.reset = () => { eyes.frames = []; eyes.sheets = {}; eyes.drawn = []; eyes.released = 0; eyes.peakPixels = pixelsAlive(); };
})();`;

/** Open the browser app on a tablet window (`s9`: the owner's tablet as measured on it, 1204 × 714 at 2.125; `engine` "mobile-chrome": Pixel 5's window, touch and pixel ratio instead; `wide`: the note list and the side panel closed, so a page is as wide as the window) with a fresh database, a PDF note of `pdf` in it, and the eyes. */
export async function openPdfNote({ pdf, dir = "dist-browser", cpu = 4, engine = "chromium", wide = false, s9 = false, measureBoot = false, throttleFirst = measureBoot, initScript = "", phone = false }) {
  const browser = await playwright.chromium.launch({ args: ["--enable-precise-memory-info"] });
  // Historical scroll builds lacked the worker. Boot measurements must use the actual build.
  const site = await serve(resolve(here, "../..", dir), measureBoot ? {} : {
    handle: async (request, response, path) => {
      if (path !== "/pdf.worker.min.mjs") return false;
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(await readFile(resolve(here, "../../public/pdf.worker.min.mjs")));
      return true;
    },
  });
  const context = await browser.newContext(phone ? PHONE : s9 ? { ...TABLET, viewport: { width: 1204, height: 714 }, deviceScaleFactor: 2.125 } : engine === "mobile-chrome" ? { ...playwright.devices["Pixel 5"], locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce" } : TABLET);
  await context.addInitScript(EYES);
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(site.base);
  await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  const made = await page.evaluate(async ({ bytes }) => {
    const form = new FormData();
    form.append("file", new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], "scroll.pdf", { type: "application/pdf" }));
    const upload = await fetch("/api/media", { method: "POST", body: form });
    const { url } = await upload.json();
    const id = crypto.randomUUID();
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, title: "捲動測試", markdown: "" }) });
    const a = await fetch(`/api/nodes/${id}/attributes/pdf_url`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: url, value_type: "text" }) });
    return { status: Math.max(r.status, a.status), id, upload: upload.status };
  }, { bytes: Buffer.from(pdf).toString('base64') });
  if (made.status >= 300 || made.upload >= 300) throw new Error(`could not make the PDF note: ${JSON.stringify(made)}`);
  await waitSaved(page);
  if (measureBoot) await page.addInitScript((id) => {
    // The browser build sends both SQL.js RPCs and API requests to workers.
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg, ...args) {
      const path = msg?.t === "request" ? msg.path.split("?")[0] : undefined;
      const surface = path === `/api/nodes/${id}/attributes` && new URLSearchParams(msg.path.split("?")[1]).get("keys")?.split(",").includes("pdf_url");
      const name = msg?.op ?? (surface ? "selected-attributes" : path);
      if (["initLocalDb", "loadBootstrapList", "getPendingWrites", "loadBootstrapRelations", "/api/bootstrap", "selected-attributes"].includes(name)) {
        const events = window.__pdfTiming.events;
        events.push({ name: name + ":start", t: Math.round(performance.now()) });
        const requestId = msg.id;
        const receive = ({ data }) => {
          if (data?.id !== requestId || (path && data.t !== "end" && data.t !== "failed")) return;
          this.removeEventListener("message", receive);
          events.push({ name: name + (data.t === "failed" || data.ok === false ? ":failed" : ":end"), t: Math.round(performance.now()) });
        };
        this.addEventListener("message", receive);
      }
      return post.call(this, msg, ...args);
    };
  }, made.id);
  // The scroll-only probes keep their original unthrottled setup.
  const cdp = await context.newCDPSession(page);
  const throttle = () => cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  if (throttleFirst) await throttle();
  await page.goto(`${site.base}/?node=${made.id}`);
  await page.waitForSelector(".pagebook-scroll [data-pdf-page]", { timeout: 60_000 });
  if (wide) {
    // The side panel and the note list closed: a page then fills the window (about 1214 × 1720 CSS px at 1250 wide).
    for (const [selector, name] of [[".workspace-grid.inspector-open", "資訊"], [".workspace-grid:not(.sidebar-collapsed)", "筆記列表"]]) {
      if (await page.locator(selector).count()) await page.getByRole("button", { name, exact: true }).first().click();
    }
    await page.waitForFunction(() => document.querySelector(".pagebook-scroll").clientWidth > 1100);
  }
  if (!throttleFirst) await throttle();
  await page.evaluate(() => window.__eyes.watch());
  return { browser, site, context, page, cdp, errors, close: async () => { await browser.close(); site.close(); } };
}
