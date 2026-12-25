#!/usr/bin/env node
// Where this browser's notes live does not change behind the person's back (backend/src/browser/notesHome.ts;
// docs/architecture/browser-app.md §4.2). One profile is opened again and again with and without OPFS, the way a browser
// update, a setting or a full disk does it, and:
//   1. an edit answered "saved" that only the log holds survives a start without OPFS (which must refuse, not start empty);
//   2. notes written without OPFS still open once the browser has it;
//   3. a failed OPFS probe write (quota) does not move the notes elsewhere;
//   4. the worker killed at any moment between choosing the place and the first save loses nothing it answered;
//   5. a copy that cannot be read opens the failure screen, which offers the other copy, and the panel explains it before switching;
//   6–7. with `--old-dir <a build of the previous main>`: a profile that build made opens, its pending edits included, and
//      one holding a copy in BOTH places opens one and can open the other. (Not in CI: it needs that second build.)
//   8. (--old-dir) the previous build killed twice between the two copies: the last edit of each is still there;
//   9. (--old-dir) "start over" with the previous build's log still waiting: after a save and a new start it is not replayed
//      into the emptied copy.
//   node e2e/browser-app/storeStays.mjs [chromium] [--dir dist-browser] [--old-dir <dir>]
// "Without OPFS" is Chromium itself with the API switched off, not the ?store=indexeddb hook.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dir = resolve(here, "../..", arg("--dir", "dist-browser"));
const oldDir = arg("--old-dir", null);
const NO_OPFS = "--disable-blink-features=FileSystemAccessOriginPrivate";
const REFUSED = "現在打不開存筆記的地方";

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profiles = [];
const profile = () => { const path = mkdtempSync(join(tmpdir(), "onden-store-stays-")); profiles.push(path); return path; };

const port = 4700 + Math.floor(Math.random() * 200);
let site = await serve(dir, { port });

/** One start of the browser on `userDataDir`. `opfs: false`: this start has no origin private file system.
 *  `opfs: "throws"`: it has one that refuses to be opened, so what it holds is unknown. */
async function start(userDataDir, { opfs = true, quota = null } = {}) {
  const throws = opfs === "throws";
  const context = await playwright.chromium.launchPersistentContext(userDataDir, { locale: "zh-TW", args: opfs ? [] : [NO_OPFS], ...(throws ? { serviceWorkers: "block" } : {}) });
  if (throws) await context.route("**/worker.js*", async (route) => {
    const response = await route.fetch();
    const refuse = 'navigator.storage.getDirectory = () => Promise.reject(new DOMException("refused", "SecurityError"));\n';
    await route.fulfill({ response, body: refuse + (await response.text()) });
  });
  // Every worker is kept so it can be ended, and `__noFlush` drops "save now": what a killed tab never gets to send.
  await context.addInitScript(() => {
    globalThis.__workers = [];
    const Original = globalThis.Worker;
    globalThis.Worker = class extends Original {
      constructor(...a) { super(...a); globalThis.__workers.push(this); }
      postMessage(message, ...rest) { if (globalThis.__noFlush && message && message.t === "flush") return undefined; return super.postMessage(message, ...rest); }
    };
  });
  const page = context.pages()[0] ?? (await context.newPage());
  if (quota !== null) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(site.base).origin, quotaSize: quota });
  }
  return { context, page };
}

/** "open" (the worker answers), "refused" (the page says it cannot reach the notes), or what else the page shows. */
async function settle(page, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const seen = await page.evaluate(async (refused) => {
      if (document.body?.innerText.includes(refused)) return "refused";
      try { return (await fetch("/api/browser-app/state", { signal: AbortSignal.timeout(1500) })).ok && globalThis.__workers.length ? "open" : null; } catch { return null; }
    }, REFUSED).catch(() => null);
    if (seen) return seen;
    await sleep(200);
  }
  return `neither: ${(await page.evaluate(() => document.body.innerText).catch(() => "")).slice(0, 80)}`;
}
async function visit(run, query = "") {
  await run.page.goto(`${site.base}${query}`);
  return settle(run.page);
}
const create = (page, title, markdown) => page.evaluate(async (note) => {
  const response = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(note) });
  return response.ok ? (await response.json()).id : null;
}, { title, markdown });
const edit = (page, id, markdown) => page.evaluate(async ({ id, markdown }) => (await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown }) })).status, { id, markdown });
/** The note's text, or null when this start does not have the note. */
const textOf = (page, id) => page.evaluate(async (id) => { const r = await fetch(`/api/nodes/${id}`); return r.ok ? ((await r.json()).markdown ?? "").trim() : null; }, id);
const state = (page) => page.evaluate(async () => (await (await fetch("/api/browser-app/state")).json()));
async function saved(page) {
  const end = Date.now() + 60_000;
  while (Date.now() < end) { const s = await state(page); if (!s.unsaved && s.lastSavedAt !== null) return true; await sleep(200); }
  return false;
}
/** The tab dies with no chance to save: what was answered since the last save is only in the log. */
async function kill(run) {
  await run.page.evaluate(() => { globalThis.__noFlush = true; for (const worker of globalThis.__workers) worker.terminate(); }).catch(() => {});
  await run.context.close();
}
async function close(run) {
  await saved(run.page).catch(() => {});
  await run.context.close();
}

async function section(name, body) {
  console.log(`\n${name}`);
  try { await body(); } catch (error) { check(`${name}: ran to the end`, false, String(error.message).split("\n")[0]); }
}

// ── 1. A start without OPFS, with an edit only the log holds ───────────────────────────────────────────────────────────
await section("1. one start without OPFS between an edit and its save", async () => {
  const home = profile();
  let run = await start(home);
  check("opens with OPFS", (await visit(run)) === "open");
  const id = await create(run.page, "只在日誌", "old words");
  await saved(run.page);
  await run.page.evaluate(() => { globalThis.__noFlush = true; });
  check("the last edit is answered", (await edit(run.page, id, "old words plus LAST EDIT")) === 200);
  await kill(run);

  run = await start(home, { opfs: false });
  const without = await visit(run);
  if (process.env.STORE_SHOTS) await run.page.screenshot({ path: join(process.env.STORE_SHOTS, "unreachable.png") });
  check("without OPFS the start says it cannot reach the notes, and does not open an empty copy", without === "refused", without);
  if (without === "open") await close(run); else await run.context.close();

  run = await start(home);
  check("with OPFS again it opens", (await visit(run)) === "open");
  const text = await textOf(run.page, id);
  check("the last edit is there", text === "old words plus LAST EDIT", String(text));
  await run.context.close();
});

// ── 2. Notes written without OPFS, then the browser has it ─────────────────────────────────────────────────────────────
await section("2. written without OPFS, opened with it", async () => {
  const home = profile();
  let run = await start(home, { opfs: false });
  check("opens without OPFS (a first visit)", (await visit(run)) === "open");
  check("in IndexedDB", (await state(run.page)).store === "indexeddb");
  const id = await create(run.page, "沒有 OPFS 時寫的", "written in IndexedDB");
  await close(run);

  run = await start(home);
  check("opens once OPFS is there", (await visit(run)) === "open");
  const text = await textOf(run.page, id);
  check("the note is there", text === "written in IndexedDB", String(text));
  await run.context.close();
});

// ── 3. The OPFS probe write fails (quota) ──────────────────────────────────────────────────────────────────────────────
await section("3. a failed probe write does not move the notes", async () => {
  const home = profile();
  let run = await start(home);
  await visit(run);
  const id = await create(run.page, "配額前寫的", "before the quota");
  await saved(run.page);
  const usage = await run.page.evaluate(async () => (await navigator.storage.estimate()).usage);
  await run.context.close();

  run = await start(home, { quota: Math.floor(usage / 2) });
  const squeezed = await visit(run);
  let during = null;
  let told = null; // what the app said about keeping it
  if (squeezed === "open") {
    const text = await textOf(run.page, id);
    check("over quota: the same notes open, not a first visit", text === "before the quota", `store ${(await state(run.page)).store}, ${String(text)}`);
    during = await create(run.page, "配額中寫的", "while over quota");
    await sleep(3000);
    told = await state(run.page);
  } else check("over quota: says it cannot reach the notes", squeezed === "refused", squeezed);
  await run.context.close();

  run = await start(home);
  await visit(run);
  check("quota back: the earlier note is there", (await textOf(run.page, id)) === "before the quota");
  // A full disk may refuse the write. It must then have been said (the page's "could not be saved" line), never "saved".
  if (during) check("quota back: the note written meanwhile is there, or the app had said it was not saved",
    (await textOf(run.page, during)) === "while over quota" || told.failed || told.unsaved, `failed ${told.failed}, unsaved ${told.unsaved}, not logged ${told.journalSkipped}, there: ${(await textOf(run.page, during)) !== null}`);
  await run.context.close();
});

// ── 4. Killed between choosing the place and the first save ────────────────────────────────────────────────────────────
await section("4. killed at every step before the first save", async () => {
  // How long a first visit takes to answer on this machine: the kills are spread over it and past it.
  let run = await start(profile());
  const began = Date.now();
  await visit(run);
  const boot = Date.now() - began;
  await run.context.close();
  const beforeReady = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95].map((f) => ({ at: Math.floor(boot * f) }));
  const afterAnswer = [0, 40, 150, 350, 520, 650, 900, 1600].map((after) => ({ after }));
  for (const moment of [...beforeReady, ...afterAnswer]) {
    for (const opfs of [true, false]) {
      const home = profile();
      const label = `${opfs ? "OPFS" : "IndexedDB"}, killed ${"at" in moment ? `${moment.at} ms into the start` : `${moment.after} ms after the answer`}`;
      let run = await start(home, { opfs });
      let id = null;
      if ("at" in moment) {
        await run.page.goto(site.base);
        await sleep(moment.at);
      } else {
        await visit(run);
        await run.page.evaluate(() => { globalThis.__noFlush = true; });
        id = await create(run.page, "第一次就寫", "typed on the first visit");
        await sleep(moment.after);
      }
      await kill(run);
      // Started the other way round: with something to lose it must have it or say it cannot reach it.
      run = await start(home, { opfs: !opfs });
      const other = await visit(run);
      const elsewhere = other === "open" && id ? await textOf(run.page, id) : null;
      check(`${label}: the other kind of start never opens without the edit`, !id || other === "refused" || elsewhere === "typed on the first visit", `${other} ${String(elsewhere)}`);
      await run.context.close();
      // And the start as before. Nothing was answered ⇒ the other start may have made its own first copy, which then stays.
      run = await start(home, { opfs });
      const again = await visit(run);
      const text = again === "open" && id ? await textOf(run.page, id) : null;
      check(`${label}: opens again${id ? " with the edit" : ""}`, again === "open" && (!id || text === "typed on the first visit"), `${again} ${String(text)}`);
      await run.context.close();
    }
  }
});

// ── 5. Profiles made by the previous main ──────────────────────────────────────────────────────────────────────────────
// ── 5. The copy that opens is damaged, the other one is fine ───────────────────────────────────────────────────────────
await section("5. a damaged copy open, a good one beside it", async () => {
  const home = profile();
  // On a page of the site that does not start the app: what the person (or the browser) did to its storage.
  const onSite = async (run, fn) => { const page = await run.context.newPage(); await page.goto(`${site.base}/manifest.webmanifest`); await page.evaluate(fn); await page.close(); };
  let run = await start(home);
  await visit(run);
  const inOpfs = await create(run.page, "OPFS 那一份", "kept in OPFS");
  await close(run);
  // A second copy, in IndexedDB: the record, the log and the page's mark forgotten, then a start without OPFS.
  run = await start(home, { opfs: false });
  await onSite(run, async () => {
    for (const name of ["onden-browser-app-home", "onden-browser-journal", "onden-trial-mark"]) await new Promise((done) => { const q = indexedDB.deleteDatabase(name); q.onsuccess = q.onerror = q.onblocked = done; });
    localStorage.clear();
  });
  check("a second copy is made without OPFS", (await visit(run)) === "open");
  const inIdb = await create(run.page, "IndexedDB 那一份", "kept in IndexedDB");
  await close(run);
  // Damaged by hand: the image gone, its tombstone left. The record says IndexedDB, so that is what opens.
  run = await start(home);
  await onSite(run, async () => {
    const db = await new Promise((done) => { const q = indexedDB.open("onden-browser-app"); q.onsuccess = () => done(q.result); });
    const tx = db.transaction("copies", "readwrite");
    tx.objectStore("copies").delete("image");
    await new Promise((done) => { tx.oncomplete = done; });
    db.close();
  });
  await run.page.goto(site.base);
  const other = run.page.getByRole("button", { name: "打開另一份" });
  check("the failure screen offers the other copy", await other.waitFor({ timeout: 90_000 }).then(() => true, () => false));
  if (process.env.STORE_SHOTS) await run.page.screenshot({ path: join(process.env.STORE_SHOTS, "failed-other-copy.png") });
  await other.click();
  await sleep(1500);
  check("and opens it", (await settle(run.page)) === "open" && (await textOf(run.page, inOpfs)) === "kept in OPFS" && (await textOf(run.page, inIdb)) === null);
  // From there the damaged one is explained before anything is switched.
  await run.page.locator(".user-chip").first().click({ timeout: 30_000 });
  await run.page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
  await run.page.getByRole("button", { name: "打開另一份" }).click({ timeout: 30_000 });
  check("the panel says the other copy cannot be read before switching", await run.page.getByRole("button", { name: "仍要打開" }).waitFor({ timeout: 10_000 }).then(() => true, () => false));
  if (process.env.STORE_SHOTS) await run.page.screenshot({ path: join(process.env.STORE_SHOTS, "damaged-other-copy.png") });
  await run.context.close();
});

if (oldDir) {
  const asOld = async () => { site.close(); site = await serve(resolve(oldDir), { port }); };
  const asNew = async () => { site.close(); site = await serve(dir, { port }); };
  for (const opfs of [true, false]) {
    await section(`5. a ${opfs ? "OPFS" : "IndexedDB"} profile of the previous build, with a pending edit`, async () => {
      const home = profile();
      await asOld();
      let run = await start(home, { opfs });
      await visit(run);
      const id = await create(run.page, "舊版寫的", "old build");
      await saved(run.page);
      await run.page.evaluate(() => { globalThis.__noFlush = true; });
      await edit(run.page, id, "old build, pending edit");
      await kill(run);
      await asNew();
      run = await start(home, { opfs });
      check("the new build opens it", (await visit(run)) === "open");
      check("with the pending edit", (await textOf(run.page, id)) === "old build, pending edit", String(await textOf(run.page, id)));
      await close(run);
      if (!opfs) return;
      run = await start(home, { opfs: false });
      check("and from then on a start without OPFS refuses", (await visit(run)) === "refused");
      await run.context.close();
    });
  }
  await section("6. a profile of the previous build, first opened by the new one without OPFS", async () => {
    const home = profile();
    await asOld();
    let run = await start(home);
    await visit(run);
    const id = await create(run.page, "只在 OPFS", "only in OPFS");
    await saved(run.page);
    await sleep(1500); // the page marks that this browser holds notes of the person's after a save
    await close(run);
    await asNew();
    run = await start(home, { opfs: false });
    check("it refuses: there is no record yet, but the notes are not in IndexedDB", (await visit(run)) === "refused");
    await run.context.close();
    run = await start(home);
    check("and with OPFS it opens with the note", (await visit(run)) === "open" && (await textOf(run.page, id)) === "only in OPFS");
    await run.context.close();
  });
  await section("7. a profile of the previous build holding a copy in both places", async () => {
    const home = profile();
    await asOld();
    let run = await start(home, { opfs: false });
    await visit(run);
    const inIdb = await create(run.page, "IndexedDB 那一份", "kept in IndexedDB");
    await close(run);
    run = await start(home);
    await visit(run);
    check("the previous build really hid the first copy", (await textOf(run.page, inIdb)) === null);
    const inOpfs = await create(run.page, "OPFS 那一份", "kept in OPFS");
    await close(run);

    await asNew();
    run = await start(home);
    check("the new build opens", (await visit(run)) === "open");
    check("on the OPFS copy, as before", (await textOf(run.page, inOpfs)) === "kept in OPFS" && (await textOf(run.page, inIdb)) === null);
    // As a person would: the avatar, the line that says where the notes are, the button.
    const openOther = async () => {
      await run.page.locator(".user-chip").first().click({ timeout: 30_000 });
      await run.page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
      if (process.env.STORE_SHOTS) await run.page.screenshot({ path: join(process.env.STORE_SHOTS, "other-copy.png") });
      await run.page.getByRole("button", { name: "打開另一份" }).click({ timeout: 30_000 });
      await sleep(1500);
      return settle(run.page);
    };
    check("says there is another copy and opens it", (await openOther()) === "open");
    check("the IndexedDB copy is all there", (await textOf(run.page, inIdb)) === "kept in IndexedDB" && (await textOf(run.page, inOpfs)) === null);
    await close(run);
    run = await start(home);
    await visit(run);
    check("the choice stays at the next start", (await textOf(run.page, inIdb)) === "kept in IndexedDB");
    check("and the way back", (await openOther()) === "open" && (await textOf(run.page, inOpfs)) === "kept in OPFS");
    await run.context.close();
  });
  // As a person would: the avatar, the line that says where the notes are, then the named button.
  const fromPanel = async (run, button) => {
    await run.page.locator(".user-chip").first().click({ timeout: 30_000 });
    await run.page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
    await run.page.getByRole("button", { name: button }).click({ timeout: 30_000 });
  };
  const switchCopy = async (run) => { await fromPanel(run, "打開另一份"); await sleep(1500); return settle(run.page); };
  /** A tab of the previous build that dies before it saves what `work` did. */
  const dies = async (home, opfs, work) => {
    const run = await start(home, { opfs });
    await visit(run);
    await run.page.evaluate(() => { globalThis.__noFlush = true; });
    await work(run.page);
    await kill(run);
  };
  /** Two copies made by the previous build; the `busier` one has saved more edits, so its number is the higher. */
  const twoOldCopies = async (home, busier = "indexeddb") => {
    const made = async (opfs, title, markdown) => {
      const run = await start(home, { opfs });
      await visit(run);
      const id = await create(run.page, title, markdown);
      if ((busier === "opfs") === opfs) for (let i = 1; i <= 6; i++) await edit(run.page, id, `${markdown} ${i}`);
      await close(run);
      return id;
    };
    const inIdb = await made(false, "IndexedDB 那一份", "kept in IndexedDB");
    const inOpfs = await made(true, "OPFS 那一份", "kept in OPFS");
    return { inIdb, inOpfs };
  };

  await section("8. the previous build killed twice between the two copies", async () => {
    const home = profile();
    await asOld();
    const { inIdb, inOpfs } = await twoOldCopies(home);
    await dies(home, false, (page) => edit(page, inIdb, "kept in IndexedDB + LAST EDIT"));
    let added = null;
    // It opens OPFS, runs that entry there, and is killed again before any save.
    await dies(home, true, async (page) => {
      await edit(page, inOpfs, "kept in OPFS + LAST EDIT");
      added = await create(page, "那時新建的", "made in OPFS meanwhile");
    });
    await asNew();
    let run = await start(home);
    check("opens", (await visit(run)) === "open");
    check("the OPFS copy has its last edit", (await textOf(run.page, inOpfs)) === "kept in OPFS + LAST EDIT", String(await textOf(run.page, inOpfs)));
    check("and the note made then", (await textOf(run.page, added)) === "made in OPFS meanwhile");
    await saved(run.page);
    check("opens the other copy", (await switchCopy(run)) === "open");
    check("the IndexedDB copy has its last edit", (await textOf(run.page, inIdb)) === "kept in IndexedDB + LAST EDIT", String(await textOf(run.page, inIdb)));
    await saved(run.page);
    check("and back", (await switchCopy(run)) === "open" && (await textOf(run.page, inOpfs)) === "kept in OPFS + LAST EDIT" && (await textOf(run.page, added)) === "made in OPFS meanwhile");
    await run.context.close();
  });

  for (const unseen of [false, true]) {
    await section(`9. start over with the previous build's log waiting${unseen ? ", OPFS not seen then" : ""}`, async () => {
      const home = profile();
      await asOld();
      await twoOldCopies(home, unseen ? "indexeddb" : "opfs");
      let added = null;
      // Logged in the place the new build will open below, and above the other copy's number: kept for that copy.
      await dies(home, !unseen, async (page) => { added = await create(page, "還沒存的", "only in the old log"); });
      await asNew();
      // Not seen: OPFS throws, and the IndexedDB copy opens.
      const now = { opfs: unseen ? "throws" : true };
      let run = await start(home, now);
      check("opens with the pending note", (await visit(run)) === "open" && (await textOf(run.page, added)) === "only in the old log");
      await saved(run.page);
      await fromPanel(run, "重新開始");
      await run.page.getByRole("button", { name: "清除並重新開始" }).click({ timeout: 30_000 });
      // The page erases, then reloads: until then the old page still answers with the note.
      const gone = async () => (await settle(run.page)) === "open" && (await textOf(run.page, added).catch(() => added)) === null;
      let startedOver = false;
      for (const end = Date.now() + 90_000; !startedOver && Date.now() < end; await sleep(500)) startedOver = await gone();
      check("starts over", startedOver);
      await close(run);
      run = await start(home, now);
      check("after its save and a new start, the old log has not come back", (await visit(run)) === "open" && (await textOf(run.page, added)) === null, String(await textOf(run.page, added)));
      await run.context.close();
    });
  }
}

site.close();
for (const path of profiles) rmSync(path, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
