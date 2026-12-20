#!/usr/bin/env node
// Adding and deleting pages in a note's 「手寫」 tab (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md, step 3), in a real engine:
// a note whose pages are [blank, three pages of a small PDF, blank] →
//   1. the page on screen is the PDF's 2nd: ⋯ › 「在這頁後面加一頁…」 › 「空白頁」 puts a blank page after it (the run is cut, no key changes);
//   2. draw on the PDF's 3rd page, ⋯ › 「刪除這一頁…」, confirm: the page leaves the list and the drawing; 「復原」 brings both back;
//   3. ⋯ › 「在這頁後面加一頁…」 › 「PDF 檔…」 with two files: the panel shows their pages as pictures; one page taken out; 「加入」 puts the pages after
//      the page on screen, the second file's chosen pages after the first's.
// Screenshots of the panel and the tab go to --shots <dir> (default: none).
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/notePagesAddDelete.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots dir]
// The pointer is a mouse (Playwright's mouse events), on the phone size too: a finger or a pen is not tested here.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const vp = VIEWPORTS.find((v) => v.id === (engine === "mobile-chrome" ? "pixel5" : "1280"));
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

/** A PDF of `pages` blank pages, 300 × 400 points, with a correct cross-reference table. */
function smallPdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>")];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

const browser = await launch();
const site = await startSite(process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser");
try {
  const { page, errors, context } = await openApp(browser, site, vp, { seed: false });
  await context.route("**/pdf.worker.min.mjs", (route) => route.fulfill({ path: new URL("../../public/pdf.worker.min.mjs", import.meta.url).pathname, contentType: "text/javascript" }));
  const shot = async (name) => { if (!shots) return; mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${engine}-${name}.png`) }); };
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  const until = async (probe, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); } return false; };
  const attr = (id, key) => page.evaluate(async ({ id, key }) => {
    const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=${key}`)).json();
    return (Array.isArray(rows) ? rows : []).find((a) => a.key === key)?.value ?? null;
  }, { id, key });
  const keys = () => page.locator("[data-page-key]").evaluateAll((els) => els.map((el) => el.getAttribute("data-page-key")));
  const open = async (query) => { await page.goto(`${site.base}?${query}`); await page.locator("[data-page-key]").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(800); };
  /** Scroll so page `key` fills most of the view (the page the new ones go after, the page that is deleted). */
  const bringUp = async (key) => {
    await page.locator(`[data-page-key="${key}"]`).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
  };
  const more = async (item) => { await page.locator("[data-pdf-more]").first().click(); await page.locator(`[${item}]`).click(); };
  const draw = async (key) => {
    const surface = page.locator(`[data-page-key="${key}"] .page-ink-surface`);
    await page.locator(`[data-page-key="${key}"] canvas.page-ink-canvas`).first().waitFor({ state: "attached", timeout: 15_000 });
    await page.waitForTimeout(300);
    const box = await surface.boundingBox();
    const x0 = box.x + box.width * 0.2, y0 = box.y + Math.min(box.height * 0.3, 160);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + i * 10, y0 + Math.sin(i / 2) * 24, { steps: 2 });
    await page.mouse.up();
  };
  /** The stored list's page keys; a run to the end of its file runs as far as the tab shows that file's pages. */
  const listKeys = async () => {
    const v = JSON.parse(await attr(NOTE, "note_pages"));
    const shown = await keys();
    return v.runs.flatMap((r) => {
      if (r.kind === "blank") return [r.id];
      const prefix = r.keyPrefix ?? r.id;
      const last = r.to ?? Math.max(r.from, ...shown.filter((k) => k.startsWith(`${prefix}:`)).map((k) => Number(k.split(":")[1])));
      return Array.from({ length: last - r.from + 1 }, (_, i) => `${prefix}:${r.from + i}`);
    });
  };
  const inkKeys = async () => { try { return Object.keys(JSON.parse(await attr(NOTE, "note_ink"))?.morePages?.pages ?? {}).sort(); } catch { return []; } };

  const upload = (pdfText, name) => page.evaluate(async ({ pdfText, name }) => {
    const form = new FormData(); form.append("file", new File([pdfText], name, { type: "application/pdf" }));
    return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
  }, { pdfText, name });
  const url = await upload(smallPdf(3), "lecture.pdf");
  const NOTE = "00000000-0000-4000-8000-0000000e0011";
  const list = { version: 1, runs: [{ id: "b1", kind: "blank" }, { id: "r1", kind: "pdf", file: url, from: 1, to: 3 }, { id: "b2", kind: "blank" }] };
  await call("POST", "/api/nodes", { id: NOTE, title: "加頁與刪頁", markdown: "" });
  await call("PUT", `/api/nodes/${NOTE}/attributes/note_pages`, { value: JSON.stringify(list), value_type: "text" });
  const view = await call("POST", `/api/nodes/${NOTE}/views`, { name: "PDF", layout: "handwriting" });
  await waitSaved(page);
  await open(`view=notes&node=${NOTE}&lens=editor&tab=${view.id}`);
  check((await keys()).join(",") === "b1,r1:1,r1:2,r1:3,b2", "the five pages, in order", (await keys()).join(","));

  // 1 — a blank page after the PDF's 2nd page.
  await bringUp("r1:2");
  await more("data-page-add");
  await page.locator('[data-add-page-kind="blank"]').click();
  const k1 = await keys();
  check(k1.length === 6 && k1.slice(0, 3).join(",") === "b1,r1:1,r1:2" && k1.slice(4).join(",") === "r1:3,b2", "a blank page went in after the page on screen; no other page's key changed", k1.join(","));
  check(await until(async () => (await listKeys()).join(",") === k1.join(",")), "the stored list says the same (the PDF run was cut)", (await listKeys()).join(","));
  await shot("1-blank-added");

  // 2 — delete the PDF's 3rd page (it has strokes), then undo.
  await bringUp("r1:3");
  await draw("r1:3");
  check(await until(async () => (await inkKeys()).includes("r1:3")), "the strokes on the PDF's 3rd page are stored", (await inkKeys()).join(","));
  await waitSaved(page);
  await bringUp("r1:3");
  await more("data-page-delete");
  const dialog = page.locator(".confirm-dialog");
  await dialog.waitFor();
  check(/5/.test(await dialog.innerText()), "the question names the page's number (5th: after the blank page added before it)", (await dialog.innerText()).replace(/\s+/g, " "));
  await shot("2-delete-confirm");
  await dialog.locator(".ui-btn--danger").click();
  check(await until(async () => !(await keys()).includes("r1:3")), "the page left the tab", (await keys()).join(","));
  check(await until(async () => !(await listKeys()).includes("r1:3")), "the page left the stored list", (await listKeys()).join(","));
  check(await until(async () => !(await inkKeys()).includes("r1:3")), "its strokes left note_ink", (await inkKeys()).join(","));
  await page.locator(".toast-action").first().click();
  check(await until(async () => (await keys()).join(",") === k1.join(",")), "「復原」 put the page back in its place", (await keys()).join(","));
  check(await until(async () => (await listKeys()).join(",") === k1.join(",")), "and in the stored list", (await listKeys()).join(","));
  check(await until(async () => (await inkKeys()).includes("r1:3")), "and its strokes in note_ink", (await inkKeys()).join(","));
  await waitSaved(page);

  // 3 — two PDFs after the first page, page 2 of the second one taken out. (On a phone the toast sits over the toolbar: close it.)
  for (const close of await page.locator(".toast-dismiss").all()) await close.click().catch(() => {});
  await page.locator(".toast").first().waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  await bringUp("b1");
  await more("data-page-add");
  await page.locator('[data-add-page-kind="pdf"]').waitFor();
  await page.locator("[data-add-page-input]").setInputFiles([
    { name: "one.pdf", mimeType: "application/pdf", buffer: Buffer.from(smallPdf(2)) },
    { name: "two.pdf", mimeType: "application/pdf", buffer: Buffer.from(smallPdf(3)) },
  ]);
  check(await until(async () => (await page.locator("[data-add-page-page]").count()) === 5), "the panel lists the two files' five pages", String(await page.locator("[data-add-page-page]").count()));
  // Drawn as a thumbnail: 96 wide, as tall as the page's shape (300 × 400 → 128). An undrawn canvas is 300 × 150, so "width > 0" proves nothing.
  const drawn = () => page.locator(".add-page-canvas").evaluateAll((els) => els.filter((c) => c.width === 96 && c.height === 128).length);
  check(await until(async () => (await drawn()) === 5), "each page is drawn as a thumbnail (96 × 128, not the canvas default)", String(await drawn()));
  await page.locator('[data-add-page-file="two.pdf"] [data-add-page-page="2"]').click();
  await shot("3-pdf-panel");
  const sheet = await page.locator(".add-page-sheet").boundingBox();
  const viewport = page.viewportSize();
  check(sheet && sheet.x >= 0 && sheet.x + sheet.width <= viewport.width + 1, "the panel fits the screen's width", JSON.stringify(sheet));
  await page.locator("[data-add-page-confirm]").click();
  check(await until(async () => (await keys()).length === 10, 60_000), "the four chosen pages are in the tab", (await keys()).join(","));
  const k3 = await keys();
  const [p1, p2] = [k3[1].split(":")[0], k3[3].split(":")[0]];
  check(k3[0] === "b1" && k3.slice(1, 5).join(",") === `${p1}:1,${p1}:2,${p2}:1,${p2}:3` && k3.slice(5).join(",") === k1.slice(1).join(","), "after the page on screen, the files in order, page 2 of the second one left out; the pages after keep their keys", k3.join(","));
  check(await until(async () => (await listKeys()).join(",") === k3.join(",")), "the stored list says the same", (await listKeys()).join(","));
  await shot("4-pdf-added");
  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (error) {
  if (shots) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(shots, `${engine}-failed.png`) }).catch(() => {});
  check(false, "the script ran to the end", String(error?.stack ?? error).slice(0, 400));
}
await browser.close();
await site.close?.();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
