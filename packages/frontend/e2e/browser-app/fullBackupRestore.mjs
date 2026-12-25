// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/fullBackupRestore.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots <folder>]
// The full backup as a person uses it on the browser version: write a note, 設定 › 資料與備份 › 完整備份 「下載」, open a second,
// empty browser profile, give it the file under 「從備份還原」, restore, and read the text there. It also checks the restore
// screen itself: the choices line up, and the confirm box names the space as the screen does, with the preview's numbers.
// mobile-chrome is Chromium with a 390×844 phone window and touch: an emulation, not a phone.
// Exit code 1 when a check fails; 2 when the browser cannot start.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";
import { READY_TEXT, waitSaved } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const flag = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const shotsDir = flag("--shots");
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

let browser;
try { browser = await playwright.chromium.launch(); } catch (error) { console.log(`SKIPPED: ${String(error).slice(0, 160)}`); process.exit(2); }
const site = await serve(resolve(here, "../..", flag("--dir") ?? "dist-browser"));
const windowOptions = engine === "mobile-chrome"
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

/** A new browser context: its own empty copy, as another computer would be. */
async function freshProfile() {
  const context = await browser.newContext({ ...windowOptions, locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce", acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(site.base);
  await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  return page;
}
const call = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}, { method, path, body });
const openSettingsData = async (page) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("onden:open-settings", { detail: "data" })));
  await page.getByText("完整備份", { exact: true }).first().waitFor({ timeout: 30_000 });
};
const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: join(shotsDir, `${engine}-${name}.png`) }); };
/** A row that opens in two steps shows its control after its title is pressed. */
const openRow = async (page, title, control) => {
  if (!await control.isVisible()) await page.getByText(title, { exact: true }).first().click();
  await control.waitFor();
};

const MARK = "這一句要跟著備份回來";
try {
  const writer = await freshProfile();
  await call(writer, "POST", "/api/nodes", { title: "備份來回", markdown: MARK });
  await waitSaved(writer);
  await openSettingsData(writer);
  const link = writer.getByRole("group", { name: "完整備份" }).getByRole("link", { name: "下載" });
  await openRow(writer, "完整備份", link);
  const download = writer.waitForEvent("download", { timeout: 120_000 });
  await link.click();
  const zip = join(tmpdir(), `full-backup-${process.pid}-${engine}.zip`);
  await (await download).saveAs(zip);

  const reader = await freshProfile();
  await openSettingsData(reader);
  const choose = reader.getByRole("group", { name: "從備份還原" }).getByRole("button", { name: "選擇檔案…" });
  await openRow(reader, "從備份還原", choose);
  await reader.getByLabel("完整備份檔").setInputFiles(zip);
  const panel = reader.getByLabel("備份還原預覽");
  const added = panel.getByText(/^新增筆記：\d+$/);
  await added.waitFor({ timeout: 60_000 });
  const newNotes = (await added.innerText()).match(/\d+/)[0];
  await panel.getByRole("radio").last().scrollIntoViewIfNeeded();
  await shot(reader, "1-preview");

  // The choices: every circle at the same left edge, its words right beside it and level with its first line.
  const rows = await panel.locator("fieldset label").evaluateAll((labels) => labels.map((label) => {
    const radio = label.querySelector("input").getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents([...label.childNodes].at(-1));
    const first = words.getClientRects()[0];
    return { radioLeft: Math.round(radio.left), gap: Math.round(first.left - radio.right), textLeft: Math.round(first.left), off: Math.round(Math.abs((first.top + first.bottom - radio.top - radio.bottom) / 2)) };
  }));
  const same = (key) => new Set(rows.map((r) => r[key])).size === 1;
  check(rows.length >= 2 && same("radioLeft") && same("textLeft") && rows.every((r) => r.gap <= 16 && r.off <= 4), "the restore choices line up", JSON.stringify(rows));

  const space = await panel.getByRole("combobox").evaluate((select) => select.selectedOptions[0].textContent);
  await panel.getByRole("button", { name: "還原", exact: true }).click();
  const dialog = reader.getByRole("alertdialog");
  const asked = await dialog.innerText();
  await shot(reader, "2-confirm");
  check(asked.includes(`「${space}」`) && asked.includes(`新增筆記：${newNotes}`), "the confirm box says the space and numbers the screen shows", asked.replace(/\s+/g, " "));
  await dialog.getByRole("button", { name: "還原", exact: true }).click();

  const result = reader.getByRole("status", { name: "還原結果" });
  const failed = reader.getByRole("group", { name: "從備份還原" }).getByRole("alert");
  // Settled: the result, or the words of a failure. Whatever is on screen is in the message when neither comes.
  await result.or(failed).first().waitFor({ timeout: 60_000 }).catch(async () => {
    await shot(reader, "3-no-result");
    console.log((await reader.getByRole("group", { name: "從備份還原" }).innerText().catch(() => "(the row is gone)")).replace(/\s+/g, " "));
  });
  await shot(reader, "3-result");
  const restored = await result.isVisible();
  check(restored, "the restore finishes", restored ? "" : await failed.first().innerText({ timeout: 1_000 }).catch(() => "no result shown"));
  // Read it as a person does: close Settings, open the note from the sidebar. A reload first: what is read is what was kept.
  await waitSaved(reader);
  await reader.goto(site.base);
  await reader.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  // A phone opens on today's note; its back arrow leads to the list.
  if (engine === "mobile-chrome") await reader.getByRole("button", { name: /^返回/ }).first().click();
  const entry = reader.getByText("備份來回", { exact: true }).first();
  await entry.click({ timeout: 30_000 }).then(() => check(true, "the note is in the new profile's list"), () => check(false, "the note is in the new profile's list"));
  const text = reader.getByText(MARK).first();
  await text.waitFor({ timeout: 30_000 }).then(() => check(true, "its text is there to read"), () => check(false, "its text is there to read"));
  await shot(reader, "4-note");
} finally {
  await browser.close();
  await site.close();
}
process.exit(failures.length ? 1 : 0);
