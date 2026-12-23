#!/usr/bin/env node
// After a rename, the notes that wrote [[old name]] are counted and the old name can be kept as an alias
// (lib/data/renameStart.ts). Run after `ONDEN_PEER_TRANSPORT=0 npm run build:browser`:
//   node e2e/browser-app/renameKeepsOldName.mjs [chromium|mobile-chrome] [--dir dist-browser] [--out folder]
// The title field is typed in: nothing shows while typing, the notice shows once the field is left, no alias is
// stored until the button is pressed (by keyboard), and the linking note's text is never changed.
// "Phone" is Playwright's Pixel 5 emulation, not a device.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const args = process.argv.slice(2);
const engine = args.find((a) => a === "chromium" || a === "mobile-chrome") ?? "chromium";
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const out = flag("--out", join(tmpdir(), "onden-rename-alias"));
mkdirSync(out, { recursive: true });

const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const device = playwright.devices[engine === "mobile-chrome" ? "Pixel 5" : "Desktop Chrome"];
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...device, locale: "zh-TW" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  [${engine}] ${name}${detail ? `  (${detail})` : ""}`); };
const shot = (name) => page.screenshot({ path: join(out, `${engine}-${name}.png`) });
const open = async (url = site.base) => { await page.goto(url); await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 90_000 }); };
const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return r.status === 204 ? null : r.json();
}, [method, path, body]);
const aliasOf = async (id) => (await api("GET", `/api/nodes/${id}/attributes`)).find?.((a) => a.key === "aliases")?.value ?? null;
const backlinkFrom = async (from, to) => (await api("GET", "/api/bootstrap")).edges.some((e) => e.source_node_id === from && e.target_node_id === to && e.status === "active");
const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); } return false; };
const BODY = "照著 [[舊的名字]] 做。\n";

try {
  await open();
  const target = await api("POST", "/api/nodes", { title: "舊的名字", markdown: "目標\n" });
  const linker = await api("POST", "/api/nodes", { title: "連過來的筆記", markdown: BODY });
  check("the two notes were made", !!target?.id && !!linker?.id);
  await page.waitForTimeout(2500);
  await open();
  await page.goto(`${site.base}?view=notes&node=${target.id}`);
  const title = page.locator(".obsidian-title-input").first();
  await title.waitFor({ timeout: 40_000 });
  await until(async () => (await title.inputValue()) === "舊的名字");
  await page.waitForTimeout(1500);

  const notice = page.locator(".toast", { hasText: "篇筆記用" });
  await title.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("新的名字", { delay: 200 });
  await page.waitForTimeout(2500); // past the autosave: the new title is stored, the field still has the focus
  check("no notice while the title is being edited", (await notice.count()) === 0);
  await title.evaluate((el) => el.blur());
  await notice.waitFor({ timeout: 20_000 });
  check("the notice counts the linking note", (await notice.innerText()).includes("1 篇筆記用 [[舊的名字]] 連到「新的名字」"), await notice.innerText());
  check("nothing is stored before the press", (await aliasOf(target.id)) === null);
  check("the notice is in a live region (screen readers)", await notice.evaluate((el) => !!el.closest('[role="status"][aria-live]')));
  await page.waitForTimeout(15_000);
  check("the notice stays until answered", (await notice.count()) === 1);
  const [box, field, view] = [await notice.boundingBox(), await title.boundingBox(), page.viewportSize()];
  check("the notice is inside the screen, below the title, at most a quarter of its height",
    box.x >= 0 && box.x + box.width <= view.width && box.y > field.y + field.height && box.height <= view.height / 4,
    `notice ${Math.round(box.y)}+${Math.round(box.height)} of ${view.height}`);
  await shot("1-notice");

  const button = notice.getByRole("button", { name: "把舊名加成別名" });
  await button.focus();
  check("the button takes the keyboard focus", await button.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  check("the press stores the alias", await until(async () => (await aliasOf(target.id)) === '["舊的名字"]'), String(await aliasOf(target.id)));
  check("the old link is a backlink again", await until(() => backlinkFrom(linker.id, target.id)));
  check("the linking note's text is unchanged", (await api("GET", `/api/nodes/${linker.id}`)).markdown === BODY);
  await shot("2-added");

  // Renaming back: a rename never removes an alias.
  await title.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("舊的名字");
  await page.keyboard.press("Enter");
  await until(async () => (await api("GET", `/api/nodes/${target.id}`)).title === "舊的名字");
  await page.waitForTimeout(1500);
  check("renamed back, the alias stays", (await aliasOf(target.id)) === '["舊的名字"]', String(await aliasOf(target.id)));
  check("and no notice is left", (await notice.count()) === 0);
  check("no script errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check(`run to the end (${String(error.message).split("\n")[0]})`, false);
  await shot("failed").catch(() => {});
}
await browser.close();
site.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${engine}: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
