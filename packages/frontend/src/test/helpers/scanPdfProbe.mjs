// Run as its own process: reads the PDF on stdin as the viewer does (our worker, openPdf's folders served from the
// installed package or, with "bare" as the only argument, none) and prints what each page's picture came out as.
/* global process, Buffer, console */
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";

const pdfjs = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const [worker, folder] = process.argv.slice(2);
GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const doc = await getDocument({ data: new Uint8Array(Buffer.concat(chunks)), verbosity: 0, ...(folder !== "bare" && { wasmUrl: join(pdfjs, "wasm/"), cMapUrl: join(pdfjs, "cmaps/"), cMapPacked: true }) }).promise;
const out = [];
for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  const ops = await page.getOperatorList();
  // Every object the page's operators wait for, then what the page holds.
  const waited = ops.argsArray.flatMap((args) => (args ?? []).map((a) => a?.data ?? a));
  const ids = [...new Set(waited.filter((a) => typeof a === "string" && /(img|mask)_/.test(a)))];
  for (const id of ids) await new Promise((done) => (id.startsWith("g_") ? page.commonObjs : page.objs).get(id, done));
  const text = (await page.getTextContent()).items.map((item) => item.str).join("");
  out.push({ ...(text && { text }), pictures: ids.map((id) => (id.startsWith("g_") ? page.commonObjs : page.objs).get(id) !== null) });
}
console.log(JSON.stringify(out));
process.exit(0);
