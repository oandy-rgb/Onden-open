#!/usr/bin/env node
// 「劃線」, 「移除」, 「→ 卡片」 and 「引用」 of an area on a PDF page of a note whose pages are listed in note_pages
// (docs/architecture/proposals/pdf-highlights-as-excerpts-2026-11-17.md, design C and 4.5), in a real engine:
// a note with one PDF page (text "Mitochondria make energy in the cell") and its 「內容」 tab removed →
//   1. the 「劃線」 tool, a drag over the words, 「劃線」 → the note's text has an excerpt whose link names the file and page 1;
//      the 「內容」 tab is back (not asked); the page shows a mark over the words; after a reload the mark is still there;
//   2. a tap on the mark, 「移除」 → the excerpt leaves the text and the mark the page; the toast's 「復原」 puts both back;
//   3. a tap on the mark, 「→ 卡片」 → a child note holds the excerpt, the note an embed of it, and the page still shows the mark;
//   4. the 「引用」 tool, a frame over the page, 「加到內容」 → the note's text ends with `![[…|ink=r1:1@…]]`, which 「內容」 shows as a picture;
//   5. a PDF note made before (pdf_url) still opens in the older view.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pdfTabMarks.mjs [chromium|mobile-chrome] [--dir dist-browser]
// The pointer is a mouse (Playwright's mouse events), on the phone size too: a finger or a pen is not tested here.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { pressInk } from "./lib/inkBar.mjs";

const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const vp = VIEWPORTS.find((v) => v.id === (engine === "mobile-chrome" ? "pixel5" : "1280"));
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

/** A one-page PDF, 300 × 400 points, with one line of text in Helvetica. */
function textPdf(line) {
  const content = `BT /F1 14 Tf 20 360 Td (${line}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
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
  // The browser build does not ship pdf.js's worker file; served from public/ as the real app's server does (notePages.mjs).
  await context.route("**/pdf.worker.min.mjs", (route) => route.fulfill({ path: new URL("../../public/pdf.worker.min.mjs", import.meta.url).pathname, contentType: "text/javascript" }));
  if (process.argv.includes("--verbose")) page.on("console", (m) => console.log("console:", m.type(), m.text().slice(0, 300)));
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  const until = async (probe, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe().catch(() => false)) return true; await page.waitForTimeout(300); } return false; };
  const body = async (id) => (await call("GET", `/api/nodes/${id}`)).markdown ?? "";
  const views = async (id) => (await call("GET", `/api/nodes/${id}/views`)).views;
  const marks = () => page.locator("[data-pdf-mark]").count();

  const url = await page.evaluate(async (pdfText) => {
    const form = new FormData(); form.append("file", new File([pdfText], "biology.pdf", { type: "application/pdf" }));
    return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
  }, textPdf("Mitochondria make energy in the cell"));
  check(typeof url === "string" && url.startsWith("/api/media/"), "the PDF is uploaded", String(url));

  // A note made the way a dropped PDF makes one: its pages listed, a 「手寫」 tab first and its 「內容」 tab removed.
  const NOTE = "00000000-0000-4000-8000-0000000e0101";
  await call("POST", "/api/nodes", { id: NOTE, title: "Biology", markdown: "" });
  await call("PUT", `/api/nodes/${NOTE}/attributes/note_pages`, { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: url, from: 1, to: 1 }] }), value_type: "text" });
  const tab = await call("POST", `/api/nodes/${NOTE}/views`, { name: "手寫", layout: "handwriting", pin_order: 0 });
  await call("POST", `/api/nodes/${NOTE}/views`, { name: "Content", layout: "content", visible_fields: [], layout_config: { hidden: true }, pin_order: 1 });
  const OLD_PDF = "00000000-0000-4000-8000-0000000e0102";
  await call("POST", "/api/nodes", { id: OLD_PDF, title: "Older PDF", markdown: "" });
  await call("PUT", `/api/nodes/${OLD_PDF}/attributes/pdf_url`, { value: url, value_type: "text" });
  await waitSaved(page);
  const contentHidden = async () => (await views(NOTE)).find((v) => v.layout === "content")?.layout_config?.hidden === true;
  check(await contentHidden(), "the note starts without its 「內容」 tab");

  const open = async () => {
    await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor&tab=${tab.id}`);
    await page.locator('[data-page-key="r1:1"]').waitFor({ timeout: 60_000 });
    await page.locator(".pdf-text-layer span", { hasText: "Mitochondria" }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
  };
  const tool = async (id) => { await pressInk(page, id); await page.waitForTimeout(200); };
  /** A drag across the words on the page, from the start of "Mitochondria" to the end of "energy". */
  const dragOverWords = async () => {
    const span = await page.locator(".pdf-text-layer span", { hasText: "Mitochondria" }).first().boundingBox();
    const y = span.y + span.height / 2;
    const from = span.x + 1, to = span.x + span.width * (24 / 36); // "Mitochondria make energy" of the 36 characters
    await page.mouse.move(from, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(from + ((to - from) * i) / 10, y, { steps: 2 });
    await page.mouse.up();
  };
  const tapMark = async () => {
    const box = await page.locator("[data-pdf-mark]").first().boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  // 1 — 劃線
  await open();
  await tool("mark");
  await dragOverWords();
  const markButton = page.locator(".pdf-mark-bar .pdf-mark-action--main");
  check(await until(async () => (await markButton.count()) === 1), "a drag over the words offers 「劃線」");
  await markButton.click();
  check(await until(async () => (await body(NOTE)).includes(`${url}#page=1:~:text=`)), "the note's text has an excerpt naming the file and page 1", JSON.stringify((await body(NOTE)).slice(0, 200)));
  check((await body(NOTE)).includes("> Mitochondria make energy"), "the excerpt quotes the words", JSON.stringify((await body(NOTE)).split("\n")[0]));
  check(await until(async () => !(await contentHidden())), "the 「內容」 tab is back, without a question");
  check(await until(async () => (await marks()) >= 1), "the page shows a mark over the words");
  await waitSaved(page);
  await open();
  check(await until(async () => (await marks()) >= 1), "after a reload the mark is still drawn (found again on the page's text)");

  // 2 — 移除 and 復原
  await tool("mark");
  await tapMark();
  const remove = page.locator(".pdf-mark-bar .pdf-mark-action", { hasText: /移除|Remove/ });
  check(await until(async () => (await remove.count()) === 1), "a tap on the mark offers 「移除」");
  await remove.click();
  check(await until(async () => !(await body(NOTE)).includes("#page=1")), "「移除」 takes the excerpt out of the text");
  check(await until(async () => (await marks()) === 0), "and the mark off the page");
  const undo = page.locator("button", { hasText: /^(復原|Undo)$/ }).last();
  await undo.click();
  check(await until(async () => (await body(NOTE)).includes("#page=1")), "「復原」 puts the excerpt back");
  check(await until(async () => (await marks()) >= 1), "and the mark");
  await waitSaved(page);

  // 3 — → 卡片
  await tapMark();
  const toCard = page.locator(".pdf-mark-bar .pdf-mark-action", { hasText: /卡片|Card/ });
  check(await until(async () => (await toCard.count()) === 1), "a tap on the mark offers 「→ 卡片」");
  await toCard.click();
  const childId = async () => (await call("GET", "/api/bootstrap")).nodes.find((n) => n.parent_id === NOTE && n.id !== NOTE)?.id ?? null;
  check(await until(async () => (await childId()) !== null), "a child note is made");
  const child = await childId();
  check(child !== null && (await body(child)).includes(`${url}#page=1:~:text=`), "the child note holds the excerpt", child ? JSON.stringify((await body(child)).slice(0, 120)) : "");
  check(await until(async () => /!\[\[[^\]]+\]\]/.test(await body(NOTE)) && !(await body(NOTE)).includes("#page=1")), "the note holds an embed of it in its place");
  check(await until(async () => (await marks()) >= 1), "the page still shows the mark (drawn from the child note)");

  // 4 — 引用 an area → 加到內容
  await tool("quote");
  const sheet = await page.locator('[data-page-key="r1:1"] .page-ink-surface').boundingBox();
  await page.mouse.move(sheet.x + sheet.width * 0.1, sheet.y + sheet.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.2, { steps: 12 });
  await page.mouse.up();
  const add = page.locator(".ink-region-bar .ink-region-copy").first();
  check(await until(async () => (await add.count()) === 1), "a frame over the page offers 「加到內容」");
  await add.click();
  check(await until(async () => /\|ink=r1:1@\d+,\d+,\d+,\d+\]\]\s*$/.test(await body(NOTE))), "the note's text ends with the area's embed", JSON.stringify((await body(NOTE)).slice(-80)));
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor&tab=content`);
  check(await until(async () => (await page.locator(".md-drawing-picture--region svg image").count()) >= 1, 60_000), "「內容」 shows the quoted area as a picture of the page");

  // 5 — the older shape opens in its own view, untouched.
  await page.goto(`${site.base}?view=notes&node=${OLD_PDF}&lens=editor`);
  check(await until(async () => (await page.locator("[data-page-key]").count()) >= 1, 60_000), "a PDF note made before still opens");
  check(await call("GET", `/api/nodes/${OLD_PDF}/attributes`).then((rows) => !rows.some((a) => a.key === "note_pages")), "and nothing was written to it");
  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (error) {
  check(false, "the script ran to the end", String(error?.stack ?? error).slice(0, 400));
}
await browser.close();
await site.close?.();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
