// The judgments of the daily production probe (prod-probe.mjs), kept apart so selftest.mjs can run them on made-up input.
// Nothing here opens a browser or reads a secret's value.

/** Words that are English on purpose in a Chinese screen (product and format names). Same idea as the list in
 *  e2e/fullstack/zzI18nAudit.spec.ts; a fresh browser profile holds no user content, so anything else English is UI chrome. */
const ALLOWED = /^(Onden|RSS|OPML|PDF|Markdown|BibTeX|DOI|URL|AI|API|CSS|HTML|JSON|Obsidian|Notion|Esc|Enter|Tab|Shift|Ctrl|Cmd|Alt|OK|ID|MCP|PWA|PNG|JPG|WebP|CSV|ZIP|SVG|PPTX|LaTeX|Anki|Zotero|GitHub|Google)$/i;
const WORD = /[A-Za-z][A-Za-z'’-]*/g;

/** A language named in itself, alone on its line: the first-run language choice (components/WelcomeBanner.tsx) offers it on
 *  a Chinese screen on purpose. Inside a longer line it is still an English string. */
const LANGUAGE_OWN_NAMES = new Set(["English"]);

/** The lines in `lines` that carry an English word of three or more letters outside ALLOWED (addresses are not words). */
export function englishUiStrings(lines) {
  const found = [];
  for (const line of lines) {
    if (LANGUAGE_OWN_NAMES.has(String(line).trim())) continue;
    const bare = String(line).replace(/https?:\/\/\S+/g, " ").replace(/\S+@\S+/g, " ");
    const words = (bare.match(WORD) ?? []).filter((w) => w.length >= 3 && !ALLOWED.test(w));
    if (words.length) found.push(String(line).trim().slice(0, 80));
  }
  return [...new Set(found)];
}

/** The server section needs three secrets. Missing any → the reason to print (and put in the report), else null.
 *  Names only; the values never go into a message. */
export function serverProbeSkipReason(env) {
  const missing = ["ONDEN_PROBE_URL", "ONDEN_PROBE_EMAIL", "ONDEN_PROBE_PASSWORD"].filter((k) => !env[k]);
  return missing.length ? `略過：巡檢帳號未設定（缺 ${missing.join("、")}）` : null;
}

/** Checks the baseline lists as 「known, waiting for a fix」: split a run's results into
 *  fresh reds (fail the run), known reds (listed, do not fail), and baseline entries that now pass (to delete from the list;
 *  the list only shrinks, scripts/ratchetLib.mjs). A baseline entry whose check did not run is neither. */
export function partitionResults(results, knownIds) {
  const known = new Set(Object.keys(knownIds));
  const fresh = results.filter((r) => !r.ok && !known.has(r.id));
  const knownRed = results.filter((r) => !r.ok && known.has(r.id));
  const removable = results.filter((r) => r.ok && known.has(r.id)).map((r) => r.id);
  return { fresh, knownRed, removable };
}

/** Remove the probe account's secrets from text before it is kept as an artifact. */
export function scrub(text, secrets) {
  let out = String(text);
  for (const s of secrets.filter((x) => x && x.length >= 3)) out = out.split(s).join("«已遮蔽»");
  return out;
}

/** Visible text of the page right now: the text people read plus title / aria-label / placeholder (what a screen shows or reads). */
export function visibleLinesInPage() {
  const lines = (document.body?.innerText ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (const el of document.querySelectorAll("[title],[aria-label],[placeholder]")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    for (const a of ["title", "aria-label", "placeholder"]) { const v = el.getAttribute(a); if (v) lines.push(v.trim()); }
  }
  return lines;
}

/** Look at the page every `everyMs` until `done()` is true or `limitMs` passes. Returns every visible line seen, when it
 *  finished (null on timeout) and whether `gate` text was ever on screen. */
export async function sampleBoot(page, { done, limitMs, everyMs = 120, gate = /正在確認工作區資料|Checking your workspace/ }) {
  const seen = new Map(); // line → first time (ms) it was seen
  const start = Date.now();
  let gateSeen = false;
  let doneAt = null;
  while (Date.now() - start < limitMs) {
    const lines = await page.evaluate(visibleLinesInPage).catch(() => null); // null: the page is navigating
    if (lines) {
      for (const l of lines) if (!seen.has(l)) seen.set(l, Date.now() - start);
      if (lines.some((l) => gate.test(l))) gateSeen = true;
    }
    if (await done().catch(() => false)) { doneAt = Date.now() - start; break; }
    await page.waitForTimeout(everyMs);
  }
  return { lines: [...seen.keys()], doneAt, gateSeen };
}

/** The one personal space the probe account may write in. The list `GET /api/spaces` gives only spaces the account belongs to,
 *  and a personal space has its owner as the only member; none, or more than one (not clear which is its own) → null, and the
 *  probe writes nothing. Never fall back to the shared default space. */
export function ownPersonalSpace(spaces) {
  const personal = (Array.isArray(spaces) ? spaces : []).filter((s) => s && s.kind === "personal" && s.id);
  return personal.length === 1 ? personal[0] : null;
}

export const NO_PERSONAL_SPACE_SKIP = "略過：巡檢帳號沒有個人空間（沒有建立任何東西）";

/** What a console error is called in the baseline: the address it came from without host and query, else the first words of the
 *  message. Same error → same name, so a NEW console error is a new red while a listed one stays known. */
export function consoleErrorName(text, url) {
  const path = String(url ?? "").replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "");
  return (path || String(text).replace(/\s+/g, " ").slice(0, 60)).slice(0, 80);
}

/** The address a console message says could not be loaded because the load was stopped, or null for any other message.
 *  WebKit words a fetch() that the page's own navigation cut off as 「Fetch API cannot load <url> due to access control
 *  checks」 (as an uncaught error its address arrives split: 「https: //host/…」). A server that answered with a status
 *  (「Failed to load resource: the server responded with a status of 404」) was not cut off. */
export function cutOffAddress(text, url) {
  const fetched = /Fetch API cannot load (https?):\s*\/+(\S+) due to access control checks/.exec(text);
  if (fetched) return `${fetched[1]}://${fetched[2]}`;
  return /^Failed to load resource: cancell?ed/i.test(text) && url ? url : null;
}

/** Listen on `page` for what a person's console would show red: `console.error` messages and exceptions nobody caught.
 *  `errors()` gives them as { name (see consoleErrorName), text }.
 *  `leaving(navigate)` runs a navigation the probe itself makes: the downloads still going when it starts, and those the
 *  old page starts before the new one arrives, are cut off by it. A 「could not load」 message naming one of those
 *  addresses is not a red; nor is one that comes while the page is leaving, whatever it names: WebKit refuses a fetch() begun
 *  then without ever saying there was a request (the app's downloads for later go on until the page is gone). A message naming
 *  any other address, and any other message, still is. */
export function collectConsoleErrors(page) {
  const seen = [];
  const going = new Set();
  const cut = new Set();
  let navigating = false;
  page.on("request", (r) => { going.add(r); if (navigating) cut.add(r.url()); });
  for (const over of ["requestfinished", "requestfailed"]) page.on(over, (r) => going.delete(r));
  page.on("pageerror", (e) => seen.push({ name: `uncaught: ${consoleErrorName(String(e), "")}`, text: String(e), url: "", navigating }));
  page.on("console", (m) => { if (m.type() === "error") seen.push({ name: consoleErrorName(m.text(), m.location().url), text: m.text(), url: m.location().url, navigating }); });
  return {
    async leaving(navigate) {
      for (const r of going) cut.add(r.url());
      navigating = true;
      try { return await navigate(); } finally { navigating = false; }
    },
    errors: () => seen.filter((e) => {
      const address = cutOffAddress(e.text, e.url);
      return address === null || !(e.navigating || cut.has(address));
    }),
  };
}

/** A fresh device has no welcome note or editor until it creates or joins one.
 * Check the usable create action before asking the worker, never a generic empty shell. */
export async function localScreenReady(page) {
  if (await page.getByText("歡迎來到 Onden 本機版").count() || await page.locator(".cm-content").count()) return true;
  const empty = page.locator(".obsidian-empty");
  const create = empty.getByRole("button", { name: "筆記 · 文字" }); // the first of its ways to start a note
  return await empty.getByText(/^(還沒有筆記|沒有開啟的筆記)$/).isVisible() && await create.isVisible() && await create.isEnabled();
}
