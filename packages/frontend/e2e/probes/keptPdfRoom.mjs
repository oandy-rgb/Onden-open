// Real Chromium, a capped origin: do the kept PDFs make room when another local write finds the device full? A fake Cache
// Storage cannot answer this (Chromium frees nothing for a deleted cache while a handle to it is held).
//   node e2e/probes/keptPdfRoom.mjs      (from packages/frontend; exits 1 when a write is lost)
// Runs the product's own code: src/lib/keptPdfSpace.ts and indexedDbStorage.ts bundled, and public/sw.js as it is.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { chromium } = await import(process.env.PLAYWRIGHT_PATH || "playwright");
const root = fileURLToPath(new URL("../..", import.meta.url));
const bundle = (await build({
  stdin: { contents: 'export * from "./src/lib/keptPdfSpace"; export { idbSave } from "./src/lib/indexedDbStorage";', resolveDir: root, loader: "ts" },
  bundle: true, write: false, format: "iife", globalName: "kept", logLevel: "silent",
})).outputFiles[0].text;
const MB = 1024 * 1024;
const server = createServer((req, res) => {
  if (req.url === "/sw.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(readFileSync(`${root}/public/sw.js`)); }
  res.setHeader("Content-Type", "text/html");
  res.end(`<!doctype html><script>${bundle.replaceAll("</script", "<\\/script")}</script>`);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const origin = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();

/** A page holding one 40 MB copy and, as every page of the app does, a handle to the store; the origin capped just above it. */
async function fullDevice() {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const cache = await caches.open("onden-pdf-v1");
    await cache.put("https://onden.invalid/pdf/a/w/big.pdf", new Response(new Blob([crypto.getRandomValues(new Uint8Array(65536)), new Uint8Array(40 * 1024 * 1024)])));
  });
  await page.reload();
  await page.evaluate(async () => { window.held = await caches.open("onden-pdf-v1"); await window.held.keys(); });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 45 * MB });
  return { context, page };
}
const usage = (page) => page.evaluate(async () => Math.round((await navigator.storage.estimate()).usage / 1024 / 1024));

let lost = 0;
for (const [name, write] of [
  ["local database snapshot (idbSave, 10 MB)", async () => {
    try { await window.kept.idbSave(new ArrayBuffer(10 * 1024 * 1024)); return "saved"; } catch (error) { return error.name; }
  }],
  ["「分享到 Onden」 (public/sw.js, 10 MB)", async () => {
    const form = new FormData();
    form.append("images", new File([new Uint8Array(10 * 1024 * 1024)], "shared.png", { type: "image/png" }));
    await fetch("/share-target", { method: "POST", body: form, redirect: "manual" });
    return (await (await caches.open("onden-share-inbox")).keys()).length === 1 ? "saved" : "not kept";
  }],
]) {
  const { context, page } = await fullDevice();
  if (name.includes("sw.js")) await page.waitForFunction(() => navigator.serviceWorker.controller);
  const before = await usage(page);
  const result = await page.evaluate(write);
  console.log(`${name}: ${result}  (usage ${before} MB -> ${await usage(page)} MB)`);
  if (result !== "saved") lost++;
  await context.close();
}
// Deleting entry by entry must not cost what deleting the cache gave: a store still under way (an old handle) brings nothing back.
{
  const { context, page } = await fullDevice();
  const back = await page.evaluate(async () => {
    await window.kept.dropKeptPdfs();
    await window.held.put("https://onden.invalid/pdf/a/w/late.pdf", new Response("%PDF"));
    return (await (await caches.open("onden-pdf-v1")).keys()).length;
  });
  console.log(`a late store through an old handle, after a drop: ${back} entries stored`);
  if (back !== 0) lost++;
  await context.close();
}
await browser.close();
server.close();
process.exit(lost ? 1 : 0);
