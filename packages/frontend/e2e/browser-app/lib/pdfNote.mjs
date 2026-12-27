// What the browser-app scripts about a note's PDF pages share: calling the app's own API from the page, waiting for a condition,
// uploading a PDF, making a note whose pages are that PDF (as a dropped PDF makes one), opening its 「手寫」 tab, picking a tool and
// dragging across a span of the page's text layer. Used by scanOcr.mjs and regionQuoteText.mjs.

/** `call(method, path, body)`: the app's API from inside the page (its session, its origin); throws on a status of 300 or more. */
import { pressInk } from "./inkBar.mjs";

export const apiOf = (page) => (method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}, { method, path, body });

/** Waits until `probe` resolves truthy (a probe that throws counts as not yet); false after `ms`. */
export const untilOf = (page) => async (probe, ms = 30_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await probe().catch(() => false)) return true;
    await page.waitForTimeout(300);
  }
  return false;
};

/** Uploads `bytes` as a PDF file named `name`; resolves its `/api/media/…` address. */
export const uploadPdf = (page, bytes, name) => page.evaluate(async ({ data, name }) => {
  const form = new FormData();
  form.append("file", new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: "application/pdf" }));
  return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
}, { data: Buffer.from(bytes).toString("base64"), name });

/** A note `id` whose pages are the PDF at `url` (one run, `r1`), its 「手寫」 tab first and its 「內容」 tab hidden, as a dropped PDF makes
 *  one — with no text read yet. Resolves the 「手寫」 tab's id. */
export async function makePdfPagesNote(call, { id, title, url }) {
  await call("POST", "/api/nodes", { id, title, markdown: "" });
  await call("PUT", `/api/nodes/${id}/attributes/note_pages`, { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: url, from: 1, to: null }] }), value_type: "text" });
  const tab = await call("POST", `/api/nodes/${id}/views`, { name: "PDF", layout: "handwriting", pin_order: 0 });
  await call("POST", `/api/nodes/${id}/views`, { name: "Content", layout: "content", visible_fields: [], layout_config: { hidden: true }, pin_order: 1 });
  return tab.id;
}

/** Opens the note's 「手寫」 tab and waits for its first page. */
export async function openPagesTab(page, site, { id, tab }) {
  await page.goto(`${site.base}?view=notes&node=${id}&lens=editor&tab=${tab}`);
  await page.locator('[data-page-key="r1:1"]').waitFor({ timeout: 60_000 });
}

/** Picks a tool of the toolbar (`mark` 「劃線」, `quote` 「引用」…). */
export async function pickTool(page, id) {
  await pressInk(page, id);
  await page.waitForTimeout(200);
}

/** A mouse drag across `fraction` (from the start) of the first text-layer span that holds `text`. */
export async function dragAcrossSpan(page, text, fraction = 1) {
  const span = await page.locator(".pdf-text-layer span", { hasText: text }).first().boundingBox();
  const y = span.y + span.height / 2;
  const from = span.x + 2, to = span.x + span.width * fraction - 2;
  await page.mouse.move(from, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(from + ((to - from) * i) / 10, y, { steps: 2 });
  await page.mouse.up();
}

/** The PDF worker, served from public/ as the real app's server does (the browser build's own copy may be missing in an older build). */
export const servePdfWorker = (context) => context.route("**/pdf.worker.min.mjs", (route) =>
  route.fulfill({ path: new URL("../../../public/pdf.worker.min.mjs", import.meta.url).pathname, contentType: "text/javascript" }));
