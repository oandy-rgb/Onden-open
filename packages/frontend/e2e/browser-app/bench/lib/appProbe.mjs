// What the bench scripts ask a running browser app, through its own /api (the fetch bridge hands it to the worker).
// Each function takes a Playwright Page on the app's origin: desktop Chromium (memoryBench.mjs, the --desktop runs) or the
// Android shell's WebView reached over adb (shellNode.mjs, shellStorageCheck.mjs). Only measures and reports.

export const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

/** The worker answers (it has opened its database). */
export const workerUp = (page, ms = 120_000) => until(() => page.evaluate(async () => { try { return (await fetch("/api/browser-app/state")).ok; } catch { return false; } }).catch(() => false), ms);

/** Every write so far is in the saved copy (the save loop has nothing left to write). */
export const savedAll = (page, ms = 300_000) => until(() => page.evaluate(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; }), ms);

export const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]); };

/** One note saved `count` times, `gapMs` apart, each time a line longer; the time of each PATCH until its answer is read. */
export const timeSaves = (page, nodeId, { count = 40, gapMs = 150, label = "量測" } = {}) => page.evaluate(async ({ id, count, gapMs, label }) => {
  let markdown = (await (await fetch(`/api/nodes/${id}`)).json()).markdown;
  const saves = [];
  for (let i = 0; i < count; i++) {
    const next = `${markdown}\n\n${label}第 ${i} 次`;
    const t = performance.now();
    const response = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: next, base_markdown: markdown }) });
    await response.arrayBuffer();
    saves.push(performance.now() - t);
    markdown = next;
    await new Promise((r) => setTimeout(r, gapMs));
  }
  return saves;
}, { id: nodeId, count, gapMs, label });

/** A new note holding `text`; returns its id. */
export const writeNote = (page, title, text) => page.evaluate(async ({ title, text }) => {
  const response = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, markdown: `# ${title}\n\n${text}` }) });
  if (!response.ok) throw new Error(`creating the note answered ${response.status}`);
  const node = await response.json();
  return node.id ?? node.node?.id;
}, { title, text });

/** Whether the note `id` is there and still holds `text`. */
export const noteHolds = (page, id, text) => page.evaluate(async ({ id, text }) => {
  const response = await fetch(`/api/nodes/${id}`);
  return response.ok && String((await response.json()).markdown ?? "").includes(text);
}, { id, text });

/** Moves a note the bench made to the trash (the app's own delete, so it can be put back). */
export const trashNote = (page, id) => page.evaluate(async (id) => (await fetch(`/api/nodes/${id}`, { method: "DELETE" })).status, id);

/** Where this origin keeps the database and what the engine promises about it: persist() state, quota and use, the
 *  saved-copy files in OPFS (names and sizes) and the IndexedDB database names. Names only, no contents. */
export const storageReport = (page) => page.evaluate(async () => {
  const MB = (n) => Math.round((n / 1048576) * 10) / 10;
  const out = { persisted: null, quotaMB: null, usageMB: null, opfs: null, indexedDb: null, store: null };
  try { out.persisted = await navigator.storage.persisted(); } catch { /* no StorageManager.persisted */ }
  try { const e = await navigator.storage.estimate(); out.quotaMB = MB(e.quota ?? 0); out.usageMB = MB(e.usage ?? 0); } catch { /* no estimate */ }
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("onden-browser-app");
    out.opfs = {};
    for await (const [name, handle] of dir.entries()) out.opfs[name] = handle.kind === "file" ? MB((await handle.getFile()).size) : "dir";
  } catch { out.opfs = null; }
  try { out.indexedDb = (await indexedDB.databases()).map((d) => d.name); } catch { /* databases() missing */ }
  try { out.store = (await (await fetch("/api/browser-app/state")).json()).media?.store ?? null; } catch { /* worker not up */ }
  return out;
});
