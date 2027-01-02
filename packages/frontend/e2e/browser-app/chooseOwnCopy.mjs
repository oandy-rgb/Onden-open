#!/usr/bin/env node
// Settings › My devices → 「這台裝置怎麼存筆記？」, the whole way there and back through the screens: the real server, the real Astro page server with the
// browser build at /own/, Chromium. Server page → unsent words stop it → keep a copy here (the password once; a second tab's unsent words stop it,
// and once sent that tab goes over too) → write with the server unreachable →
// it reaches the server → back to the server only → nothing of the own copy is left and the words are there. A phone-sized screen cannot choose it.
//   npm run build --workspace=packages/frontend                       (with PUBLIC_API_BASE_URL= empty)
//   ONDEN_BUILD_ID=<id> node scripts/build-browser.mjs --peer-test --local-node      (repo root)
//   then: node e2e/browser-app/chooseOwnCopy.mjs [--width 390] [--shots <folder>]     (screenshots light and dark; the window is 1440 wide unless said)
// Exit 1 when a check fails; 2 when it cannot start.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PASSWORD, startPeerRig, until } from "./helpers/peerRig.mjs";
import { openSettings } from "./helpers/phoneShell.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const build = resolve(frontend, arg("--dir", "dist-browser-node-test"));
const shots = arg("--shots", null);
const width = Number(arg("--width", "1440"));
const narrow = width < 900;
const webDir = join(frontend, "dist");
const served = join(webDir, "client/own");
if (!existsSync(join(webDir, "server/entry.mjs")) || !existsSync(join(build, "worker.js"))) {
  console.log("SKIP  needs packages/frontend/dist (npm run build) and the --peer-test --local-node browser build");
  process.exit(2);
}
if (shots) mkdirSync(shots, { recursive: true });
rmSync(served, { recursive: true, force: true });
cpSync(build, served, { recursive: true });
process.on("exit", () => rmSync(served, { recursive: true, force: true }));

const rig = await startPeerRig({ dir: build, webDir });
const { check, phone, hubUrl, cut } = rig;
const own = `${hubUrl}/own/`;
const promise = () => {
  if (!navigator.storage) return;
  Object.defineProperty(navigator.storage, "persist", { configurable: true, value: async () => true });
  Object.defineProperty(navigator.storage, "persisted", { configurable: true, value: async () => true });
};
await rig.context.addInitScript(promise);
// while "e2e-hold-setup" is set, the page that sets the copy up waits at its first step
await rig.context.addInitScript(() => {
  if (!location.search.includes("keep=1")) return;
  const has = caches.has.bind(caches);
  caches.has = async (name) => {
    while (localStorage.getItem("e2e-hold-setup")) await new Promise((done) => setTimeout(done, 200));
    return has(name);
  };
});
const page = await rig.context.newPage();
await page.setViewportSize({ width, height: narrow ? 844 : 900 });
page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));

const at = (url) => page.url().split("?")[0] === url;
const screenText = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(-300));
const appOpen = () => until(async () => page.locator(narrow ? ".mobile-bottom-nav" : ".app-topbar").first().isVisible(), 120_000);
// the window keeps its width: narrowing it draws the settings screen again and closes what is open on it
const shot = async (target, name) => {
  if (!shots) return;
  for (const scheme of ["light", "dark"]) {
    await target.emulateMedia({ colorScheme: scheme });
    await target.waitForTimeout(600);
    await target.screenshot({ path: join(shots, `${name}-${width}-${scheme}.png`) });
  }
  await target.emulateMedia({ colorScheme: "light" });
};
const signIn = (target) => target.evaluate(async (password) => (await fetch("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@centre.test", password }) })).status, PASSWORD);
// on the own copy the way back is 「改回連著伺服器…」 alone: the row has no second button for it
const openDevices = async (target, button = "這台怎麼存…") => {
  if (narrow) await openSettings(target);
  else await target.locator(".app-topbar .topbar-settings").click({ timeout: 60_000 });
  await target.getByRole("dialog").getByRole("button", { name: "資料與備份" }).first().click();
  await target.getByRole("button", { name: button }).scrollIntoViewIfNeeded({ timeout: 60_000 });
};
const choose = async (target) => {
  // on a narrow window an open note has no way to settings: the list has
  if (narrow) await target.goto(`${new URL(target.url()).origin}${new URL(target.url()).pathname}?view=notes`);
  await openDevices(target);
  await target.getByRole("button", { name: "這台怎麼存…" }).click();
  return target.getByRole("dialog", { name: "這台裝置怎麼存筆記？" });
};
const editor = () => page.locator(".md-editor-cm .cm-content").first();
const words = () => editor().innerText().catch(() => "");
const typeAtEnd = async (text) => {
  await editor().click({ timeout: 60_000 });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
  await page.waitForTimeout(2500);
};

try {
  await page.goto(`${hubUrl}/`);
  check("the owner signs in on the server page", await signIn(page) === 200);
  const made = await phone.call("/api/nodes", { method: "POST", body: { title: "換來換去", markdown: "原本的字" } });
  const id = made.json.id ?? made.json.node?.id;
  const note = (base) => `${base}?view=notes&node=${id}`;
  const onServer = async (text) => (await phone.call(`/api/nodes/${id}`)).text.includes(text);
  await page.goto(note(`${hubUrl}/`));
  check("the server page opens the note", await until(async () => (await words()).includes("原本的字"), 60_000), await screenText());

  // ── words not yet sent stop it ──────────────────────────────────────────────────────────────────────────────────
  cut((path) => path.startsWith(`/api/nodes/${id}`));
  await typeAtEnd(" 還沒送出的字");
  let dialog = await choose(page);
  await shot(page, "1-before");
  await dialog.getByRole("button", { name: "改成自己存一份" }).click();
  check("with words not sent, it stays and says how many", await until(async () => /沒送出/.test(await dialog.innerText()), 60_000) && at(`${hubUrl}/`), await screenText());
  await shot(page, "2-unsent");
  cut(null);
  await page.goto(note(`${hubUrl}/`));
  check("…and they reach the server once it is back", await until(() => onServer("還沒送出的字"), 120_000));

  // ── keeping a copy here, with a second tab on the server page ───────────────────────────────────────────────────
  // What a second tab did not send stops the choice, whether that tab was closed meanwhile or is still open. The last step is
  // taken by the server page, which alone knows what it holds.
  const secondTab = async (has) => {
    const tab = await rig.context.newPage();
    await tab.setViewportSize({ width, height: narrow ? 844 : 900 });
    await tab.goto(note(`${hubUrl}/`));
    check("a second tab opens the note on the server page", await until(async () => (await tab.locator(".md-editor-cm .cm-content").first().innerText().catch(() => "")).includes(has), 60_000));
    return tab;
  };
  const typeIn = async (tab, text) => {
    await tab.locator(".md-editor-cm .cm-content").first().click({ timeout: 60_000 });
    await tab.keyboard.press("Control+End");
    await tab.keyboard.type(text);
    await tab.waitForTimeout(2500);
  };
  const chosen = () => page.evaluate(() => caches.has("onden-own-copy"));
  const keepAgain = async () => {
    await page.goto(note(`${hubUrl}/`));
    const again = await choose(page);
    await again.getByRole("button", { name: "改成自己存一份" }).click();
  };
  const closed = await secondTab("還沒送出的字");
  dialog = await choose(page);
  await dialog.getByRole("button", { name: "改成自己存一份" }).click();
  check("it opens the page that sets the copy up", await until(async () => page.url().startsWith(`${own}?keep=1`), 60_000), page.url());
  await page.getByLabel("你在伺服器的密碼").fill("not the password", { timeout: 120_000 });
  await page.getByRole("button", { name: "開始" }).click();
  check("a wrong password is said in words, and nothing changes", await until(async () => /密碼/.test(await page.getByRole("alert").innerText()), 60_000), await screenText());
  await page.getByLabel("你在伺服器的密碼").fill(PASSWORD);
  await shot(page, "3-password");
  check("nothing is chosen yet", !(await chosen()));
  cut((path) => path.startsWith(`/api/nodes/${id}`));
  await typeIn(closed, " 關掉分頁的字");
  await closed.close();
  await page.getByRole("button", { name: "開始" }).click();
  check("words a closed tab left stop the choice, and the server page says so", await until(async () => /沒有換/.test(await screenText()), 420_000) && at(`${hubUrl}/`), `${page.url()} ${await screenText()}`);
  check("…nothing is chosen", !(await chosen()));
  await shot(page, "3a-closed-tab-held");
  cut(null);
  await page.goto(note(`${hubUrl}/`));
  check("…and they reach the server once it is back", await until(() => onServer("關掉分頁的字"), 120_000));

  const other = await secondTab("關掉分頁的字");
  // typed after the dialog let the choice start and before the setup page goes on: the page is held while the other tab types
  cut(null);
  await page.evaluate(() => localStorage.setItem("e2e-hold-setup", "1"));
  await keepAgain();
  await until(async () => page.url().startsWith(`${own}?keep=1`), 60_000);
  cut((path) => path.startsWith(`/api/nodes/${id}`));
  await typeIn(other, " 乙分頁的字");
  await page.evaluate(() => localStorage.removeItem("e2e-hold-setup"));
  check("an open tab's words not sent stop the choice, and it is said here", await until(async () => /另一個開著伺服器網頁的分頁/.test(await screenText()), 420_000), await screenText());
  check("…nothing is chosen", !(await chosen()));
  check("…and the other tab says nothing changed", await until(async () => /沒有換/.test(await other.getByRole("dialog").innerText().catch(() => "")), 30_000));
  await shot(other, "3b-other-tab-held");
  cut(null);
  await other.getByRole("button", { name: "知道了" }).click();
  check("…its words reach the server once it is back", await until(() => onServer("乙分頁的字"), 120_000));

  // a tab that never hears the others (frozen, or in the back/forward cache, as it was then)
  const deaf = await rig.context.newPage();
  await deaf.addInitScript(() => {
    const Real = window.BroadcastChannel;
    window.BroadcastChannel = class extends Real { constructor(name) { super(name === "onden-own-copy-handoff" ? "deaf" : name); } };
  });
  await deaf.goto(note(`${hubUrl}/`));
  check("a third tab that hears nothing opens the note", await until(async () => (await deaf.locator(".md-editor-cm .cm-content").first().innerText().catch(() => "")).includes("乙分頁的字"), 60_000));
  await keepAgain();
  check("asked again, the other tab goes to the own copy", await until(async () => other.url().split("?")[0] === own, 420_000), other.url());
  // the own copy opens in one tab at a time: whichever gets there first holds it, so the other tab is closed here
  await other.close();
  check("the own copy opens", await until(async () => page.url().split("?")[0] === own && !page.url().includes("keep="), 420_000), `${page.url()} ${await screenText()}`);
  check("…with the app on screen", await appOpen(), await screenText());
  await deaf.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  check("the tab that heard nothing goes over when it comes back", await until(async () => deaf.url().split("?")[0] === own, 120_000), deaf.url());
  await deaf.close();
  await page.goto(note(own));
  check("…and the note is here", await until(async () => (await words()).includes("乙分頁的字"), 120_000), await screenText());
  await openDevices(page, "改回連著伺服器…");
  check("…where 「改回連著伺服器…」 is the one way back", await page.getByRole("button", { name: "這台怎麼存…" }).count() === 0);
  await shot(page, "4-kept");
  await page.goto(note(`${hubUrl}/`));
  check("/ opens the own copy from now on", await until(async () => at(own), 60_000), page.url());

  // ── no network ──────────────────────────────────────────────────────────────────────────────────────────────────
  await until(async () => (await words()).includes("原本的字"), 60_000);
  cut(() => true);
  await page.goto(note(`${hubUrl}/`));
  check("with the server unreachable it opens", await until(async () => (await words()).includes("原本的字"), 180_000), await screenText());
  await typeAtEnd(" 斷網打的字");
  await shot(page, "5-offline");
  cut(null);
  check("what was typed offline reaches the server", await until(() => onServer("斷網打的字"), 300_000));

  // ── back to the server only ─────────────────────────────────────────────────────────────────────────────────────
  await page.goto(`${own}?view=notes`);
  await appOpen();
  await openDevices(page, "改回連著伺服器…");
  await shot(page, "6-back");
  await page.getByRole("button", { name: "改回連著伺服器…" }).click();
  const clear = page.getByRole("dialog", { name: "改回連著伺服器" });
  await clear.getByLabel("你在伺服器的密碼").fill(PASSWORD, { timeout: 180_000 });
  await clear.getByRole("button", { name: "清掉這台的那份" }).click();
  check("it lands on the server page", await until(async () => at(`${hubUrl}/`), 120_000), page.url());
  await page.waitForTimeout(3000);
  const left = await page.evaluate(async () => ({
    workers: (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname),
    caches: await caches.keys(),
  }));
  check("the own copy's worker, program and choice are gone", left.workers.join() === "/" && !left.caches.some((name) => name === "onden-own-copy" || name.startsWith("onden-program:") || name.startsWith("onden-on-demand:")), JSON.stringify(left));
  await page.goto(note(`${hubUrl}/`));
  if (!(await until(async () => (await words()).includes("原本的字"), 15_000))) await signIn(page).then(() => page.reload());
  check("…and all the words are there", await until(async () => { const text = await words(); return text.includes("還沒送出的字") && text.includes("關掉分頁的字") && text.includes("斷網打的字"); }, 60_000), await screenText());

  // ── a phone ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const small = await rig.context.browser().newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "zh-TW" });
  await small.addInitScript(promise);
  const handset = await small.newPage();
  await handset.goto(`${hubUrl}/`);
  await signIn(handset);
  await handset.goto(`${hubUrl}/?view=notes&settings=data`);
  await handset.waitForTimeout(3000);
  const row = handset.getByRole("button", { name: "這台怎麼存…" });
  if (!(await row.isVisible().catch(() => false))) {
    await handset.locator(".mobile-bottom-nav").waitFor();
    await openSettings(handset);
    await handset.getByRole("dialog").getByRole("button", { name: "資料與備份" }).first().click();
  }
  await row.click({ timeout: 60_000 });
  const onPhone = handset.getByRole("dialog", { name: "這台裝置怎麼存筆記？" });
  check("a phone sees the two kinds and cannot choose its own copy", await onPhone.getByRole("button", { name: "改成自己存一份" }).isDisabled() && /手機的瀏覽器還不能/.test(await onPhone.innerText()));
  if (shots) await handset.screenshot({ path: join(shots, "7-phone.png") });
  await small.close();
} catch (error) {
  check("the script ran to its end", false, String(error).split("\n")[0]);
  if (shots) await page.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
}
await rig.finish();
