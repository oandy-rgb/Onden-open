#!/usr/bin/env node
// 點圖片不跳走: tapping a picture in the middle of a note (browser app, real editor):
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/imageTap.mjs [chromium|mobile-chrome] [--shots <dir>]
// The caret stays where it was (or the picture is selected), the page does not scroll to the end of the note,
// the keyboard does not open for the tap, and the picture is still a picture. Two taps: with the editor not focused, and
// with the caret already on a line above the picture. The picture sits mid-note, so the page is scrolled before the tap
// and a jump would show. mobile-chrome is an emulation (touch), not a tablet. --shots saves the page after each tap.

import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const device = playwright.devices[engine === "mobile-chrome" ? "Pixel 5" : "Desktop Chrome"];
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });

/** A W×H PNG (noisy gradient, so it takes a moment to decode). */
function png(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { raw[o + 1 + x * 3] = (x * 255 / w) | 0; raw[o + 2 + x * 3] = (y * 255 / h) | 0; raw[o + 3 + x * 3] = (x * y) & 255; }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}


const site = await serve(resolve(here, "../..", "dist-browser"));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const image = png(600, 400);

const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...device, ...(engine === "chromium" ? { viewport: { width: 1280, height: 800 } } : {}), locale: "zh-TW" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, method, body]);
  const open = async (id) => {
    for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) break; await page.waitForTimeout(400); }
    await page.goto(`${site.base}?view=notes&node=${id}`);
    await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
  };
  const para = (n) => `第 ${n} 段：` + "這是一段用來撐高頁面的中文文字，內容不重要。".repeat(6);
  // The browser app's Service Worker answers /api/media, so the picture goes in through the upload route.
  const upload = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const form = new FormData(); form.append("file", new File([bytes], "photo.png", { type: "image/png" }));
    const r = await fetch("/api/media", { method: "POST", body: form });
    return { status: r.status, ...(await r.json()) };
  }, image.toString("base64"));
  check("photo uploaded", upload.status === 200 || upload.status === 201);
  const markdown = [...Array.from({ length: 18 }, (_, i) => para(i + 1)), `![照片](${upload.url})`, ...Array.from({ length: 40 }, (_, i) => para(i + 19))].join("\n\n");
  const note = await api("/api/nodes", "POST", { title: `圖片點擊 ${Date.now()}`, markdown });
  await open(note.json.id);
  await page.waitForTimeout(1200);

  const state = () => page.evaluate(() => {
    const sel = window.getSelection();
    const anchor = sel?.anchorNode ? (sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode) : null;
    return {
      line: anchor?.closest?.(".cm-line")?.textContent?.slice(0, 12) ?? null,
      focused: !!document.activeElement?.closest?.(".cm-content"),
      scrollTop: Math.max(0, ...[...document.querySelectorAll("*")].map((e) => Math.round(e.scrollTop))),
      pictures: document.querySelectorAll(".cm-embed img.cm-md-image").length,
    };
  });
  const img = page.locator(".cm-embed img.cm-md-image").first();
  const lastText = await page.locator(".md-editor-cm .cm-line").last().textContent();
  const tapPicture = async () => {
    const box = await img.boundingBox();
    if (engine === "mobile-chrome") await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(800);
  };

  // 1. The editor is not focused: the tap selects the picture and opens no keyboard.
  // The editor draws only the lines near the screen: scroll down until the picture is drawn, then bring it into view.
  const content = await page.locator(".md-editor-cm .cm-content").first().boundingBox();
  for (let i = 0; i < 40 && await img.count() === 0; i++) {
    await page.mouse.move(content.x + content.width / 2, Math.min(content.y + 200, 500));
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(150);
  }
  await img.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const before = await state();
  check("the page is scrolled before the tap (the picture is mid-note)", before.scrollTop > 200, `scrollTop ${before.scrollTop}`);
  await tapPicture();
  const after = await state();
  console.log(JSON.stringify({ before, after }));
  if (shots) await page.screenshot({ path: join(shots, `${engine}-tap-unfocused.png`) });
  check("the caret did not go to the end of the note", after.line === before.line && !(after.line && lastText && lastText.startsWith(after.line)), `caret line ${after.line}`);
  check("the page did not scroll away from the picture", Math.abs(after.scrollTop - before.scrollTop) < 40, `${before.scrollTop} -> ${after.scrollTop}`);
  check("the tap did not focus the text (no keyboard)", !after.focused);
  check("the picture is still a picture", after.pictures === 1);
  check("the tapped picture shows as selected", await page.locator(".cm-md-images.cm-md-image-selected, .cm-md-image-selected").count() === 1);

  // 2. The caret is already on the line above the picture: the tap leaves it there and the page where it was.
  const above = page.locator(".md-editor-cm .cm-line", { hasText: "第 18 段：" }).first();
  const lineBox = await above.boundingBox();
  if (engine === "mobile-chrome") await page.touchscreen.tap(lineBox.x + 20, lineBox.y + lineBox.height / 2);
  else await page.mouse.click(lineBox.x + 20, lineBox.y + lineBox.height / 2);
  await page.waitForTimeout(600);
  const placed = await state();
  check("the caret is on the line above the picture", placed.focused && (placed.line ?? "").startsWith("第 18 段"), `caret line ${placed.line}`);
  await tapPicture();
  const kept = await state();
  console.log(JSON.stringify({ placed, kept }));
  if (shots) await page.screenshot({ path: join(shots, `${engine}-tap-with-caret.png`) });
  check("with a caret: it stays on its line", kept.line === placed.line, `${placed.line} -> ${kept.line}`);
  check("with a caret: the page did not scroll", Math.abs(kept.scrollTop - placed.scrollTop) < 40, `${placed.scrollTop} -> ${kept.scrollTop}`);
  check("no page errors", errors.length === 0, errors.join("; "));
} finally {
  await browser.close();
  site.close();
}
console.log(`${engine}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
