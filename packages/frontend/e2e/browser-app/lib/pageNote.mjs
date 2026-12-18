// Small helpers for the scripts that drive a note's pages in the browser app (a 「手寫」 tab with PDF pages): the app's own API
// called from the page, a stored attribute read back, a PDF and a picture made in memory, and waiting for a condition.
// Here, not beside the scripts: every .mjs one level up is a script CI runs (ciReach.guard.test.ts).

/** A PDF of `pages` blank pages, 300 × 400 points, with a correct cross-reference table. */
export function smallPdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>")];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** A 400 × 300 PNG (one colour), as a file for an <input type=file>. */
export function smallPng(name = "diagram.png") {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAZAAAAEsCAIAAABi1XKVAAAC90lEQVR42u3UQQ0AAAjEsBOGMCQiCx2QJlWwx1I9ACdEAsCwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDEsFwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMSwXAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAAw5IAMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsADDUgEwLADDAgwLwLAADAswLADDAjAswLAADAvAsIDPFmZw9bormPJEAAAAAElFTkSuQmCC";
  return { name, mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

/** The app's API as the page calls it (same origin, the app's own worker answers). */
export function appApi(page) {
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  /** A note's stored attribute (null when it has none). */
  const attr = (id, key) => page.evaluate(async ({ id, key }) => {
    const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=${key}`)).json();
    return (Array.isArray(rows) ? rows : []).find((a) => a.key === key)?.value ?? null;
  }, { id, key });
  /** Upload text as a file; resolves the address it was stored at. */
  const upload = (text, name, type) => page.evaluate(async ({ text, name, type }) => {
    const form = new FormData(); form.append("file", new File([text], name, { type }));
    return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
  }, { text, name, type });
  return { call, attr, upload };
}

/** Polls `probe` until it is true or `ms` pass; resolves whether it became true. */
export async function until(page, probe, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); }
  return false;
}
