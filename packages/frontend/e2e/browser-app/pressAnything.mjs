#!/usr/bin/env node
// 亂按：在瀏覽器版（真 Chromium）上，先把每一種控制項各按一次（lib/pressExplore.mjs），剩下的時間從走到過的狀態挑一個接著隨機走：
// 每一步從畫面找出現在真的按得到的東西按一個，混著打字、貼上、復原、拖段落、換筆記、重新整理。
// 桌面與手機寬各一輪。帳本自己記：只看這支腳本打進去的字，和從存起來的內文讀到的字；不呼叫產品的合併或比對。
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser（根目錄），然後：
//   node e2e/browser-app/pressAnything.mjs [--minutes 10] [--steps N] [--only desktop|phone] [--dir dist-browser] [--out <資料夾>]
//   PROPS_SEED=<種子> 重播同一個種子；--replay <replay.json> 照清單重播。
//   --shard i/n 把窮舉的清單分給 n 台，這一台做第 i 份；--explore <0–1> 窮舉最多用掉每個寬度多少時間。
//   --history <pressed.json> 讀上次按過什麼（沒有這個檔照常跑），沒按過的先按，跑完寫回去。同一個種子加同一份清單，走法相同。
// 存檔有時出事：頁面交給後端的寫入，照種子有一段時間會慢、送不出去、或收了但回應沒回來；查帳前先恢復並等存完。
// 嵌入：自己放一則有兩段一樣的字的筆記，第二段嵌進同一則與另一則；嵌入框開著時，別處可能改掉或刪掉其中一段。
// 帳本抓不到的：名稱像刪除、復原、合併、獨立出去的控制項和 Ctrl+Z，按完照存起來的重新記帳，它們自己弄丟字看不出來。
// 紅的條件：打進去的字少了或變多、沒刪的筆記不見、主控台有錯、畫面空白或沒東西可按、按鈕按了兩次都沒反應、整輪一次都沒打進內文、嵌入框打字改到沒人動過的段落。
// 紅了會把清單縮短（--shrink-minutes，預設 4）、印出來並寫到 <out>/replay.json，附最短那次的錄影。
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { contextOptions, playwright, VIEWPORTS } from "../layout-audit/env.mjs";
import { IDS, seedFixedData } from "../layout-audit/seed.mjs";
import { locate, look, pressOnce, shouldAnswer, watchChanges } from "./lib/pressControls.mjs";
import { counted, explore, standby } from "./lib/pressExplore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dist = resolve(here, "../..", arg("--dir", "dist-browser"));
const out = resolve(arg("--out", join(here, "../screens/out/press-anything")));
const minutes = Number(arg("--minutes", "10"));
const maxSteps = Number(arg("--steps", "100000"));
const shrinkMinutes = Number(arg("--shrink-minutes", "4"));
const only = arg("--only", null);
const replayFile = arg("--replay", null);
const shard = arg("--shard", "1/1").split("/").map(Number);
const exploreShare = Number(arg("--explore", "0.7"));
const historyFile = arg("--history", null);
const seed = Number(process.env.PROPS_SEED || randomInt(1, 2 ** 31 - 1));
if (!existsSync(join(dist, "worker.js"))) { console.log(`SKIP  no build at ${dist}: run ONDEN_PEER_TRANSPORT=0 npm run build:browser`); process.exit(2); }

/** 不按的控制項，每一條寫原因。比對控制項的名稱。 */
const EXCLUDED = [
  [/登出|切換帳號/, "離開這個工作階段，後面沒有畫面可按"],
  [/清除|清空|重設|抹除/, "清空整個資料，帳本就沒有東西可比"],
  [/永久刪除|刪除空間|刪除工作區/, "救不回來的整批刪除"],
  [/匯出|下載|另存|備份/, "下載檔案到電腦"],
  [/匯入|還原|上傳|選擇檔案|附件|插入圖片|拍照|掃描/, "打開系統的選檔視窗，或把整份資料換掉"],
  [/列印|PDF/, "打開系統列印視窗"],
  [/分享|發布|發佈|部署|GitHub/i, "離開這個網站或把內容送出去"],
  [/語言|English|Language/i, "換語言後，這支腳本認不出控制項的名稱"],
  [/加入我的裝置|配對|連線到伺服器/, "連到別台機器"],
  [/錄音|語音|聽寫|定位|目前位置|通知權限/, "要瀏覽器權限，無頭瀏覽器沒有裝置"],
];
const excluded = (control) => EXCLUDED.find(([re]) => re.test(control.name))?.[1] ?? null;
/** 按了之後字本來就可能變少、變多的控制項；另外的控制項按完，每一個字都要剛好還在。 */
const MAY_CHANGE_TEXT = /刪|移除|移到垃圾|垃圾桶|復原|還原|回到這版|重做|撤|取消|剪下|合併|拆|轉成|轉為|複製|重複|套用|取代|範本|接受|拒絕|版本|歷史|確定|^是$|移出|排序段落|清掉|獨立|抽出|展開回|攤開/;
/** 按了本來就可能什麼都不變：剪貼簿、通知、已經在那裡（今天）、已經到頭（上移下移）、畫在 canvas 上（關係圖已經是整張）、
 *  要按住拖的把手（手機的段落把手，名稱就寫著按住拖動；點一下不搬東西）。 */
const MAY_DO_NOTHING = /複製|通知|復原|重做|重新整理|現在同步|打開瀏覽器|今天|捲到|全部展開|全部收合|全部收起|上移|下移|左移|右移|縮排|凸排|顯示整張圖|符合寬度|^按住拖動/;
/** 已經開了 issue、按了沒反應的控制項（CSS 選擇器）。修好一條就刪一行。 */
const KNOWN_DEAD = [
  [".nh .wikilink-token:not(.known)", "#3796 歷史畫面裡連到不存在筆記的連結"],
  ['[data-tool="convertTask"]', "#3814 已經是任務的行還提供「轉成待辦任務」"],
];
/** 主控台可以出現的訊息，每一條寫原因。 */
const CONSOLE_OK = [
  [/RangeError: Invalid position \d+ in document of length \d+/, "#3816 段落把手用了復原前的位置"],
  [/net::ERR_(FAILED|BLOCKED_BY_CLIENT|INTERNET_DISCONNECTED)/, "這支腳本擋掉了往外連的請求"],
];
/** 主要頁面（網址的 view）。一輪裡一次都沒按到就紅。 */
const MAIN_PAGES = ["notes", "tasks", "graph", "capture"];
const EMBED_SOURCE = "00000000-0000-4000-8000-000000000901";
const EMBED_HOST = "00000000-0000-4000-8000-000000000902";
const NOTE_IDS = [EMBED_SOURCE, EMBED_HOST, IDS.long, IDS.parent, IDS.childA, IDS.childB, IDS.childC, IDS.taskNote, IDS.slidesNote, IDS.longTitle];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function random(s) {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Red extends Error {
  constructor(kind, detail) { super(`${kind}：${detail}`); this.kind = kind; }
}

/** 放進頁面：包住 window.fetch（瀏覽器版之後換成它自己的也照包），故障開著時照種子弄壞一部分寫入。
 *  開關放在 sessionStorage，重新整理後故障還在。腳本自己的寫入帶 x-press，不碰。 */
function faults() {
  let current = window.fetch;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    set: (next) => { current = next; },
    get: () => {
      const inner = current;
      return async (input, init) => {
        const send = () => inner.call(window, input, init);
        const state = JSON.parse(sessionStorage.getItem("press-faults") ?? "null");
        const method = (init?.method ?? input?.method ?? "GET").toUpperCase();
        const url = String(input?.url ?? input);
        if (!state || method === "GET" || method === "HEAD" || !url.includes("/api/") || /\/api\/(peer|browser-app)/.test(url) || new Headers(init?.headers).has("x-press")) return send();
        state.n = (Math.imul(state.n, 48271) >>> 0) % 2147483647 || 1;
        sessionStorage.setItem("press-faults", JSON.stringify(state));
        const roll = state.n % 10;
        if (roll < 2) throw new TypeError("Failed to fetch");
        // 等了很久才失敗：這段時間裡後面的存檔可能已經交出來了。
        if (roll < 3) { await new Promise((done) => setTimeout(done, 1500 + (state.n % 3000))); throw new TypeError("Failed to fetch"); }
        if (roll < 5) { await send(); throw new TypeError("Failed to fetch"); }
        if (roll < 8) await new Promise((done) => setTimeout(done, 500 + (state.n % 2500)));
        return send();
      };
    },
  });
}

/** 故障關掉，讓頁面知道網路回來了。 */
async function recover(run) {
  if (!run.flaky) return;
  run.flaky = 0;
  await run.page.evaluate(() => { sessionStorage.removeItem("press-faults"); dispatchEvent(new Event("online")); }).catch(() => {});
  await sleep(1500);
}

/** 控制項名稱裡要換成代稱的字：走過程中看過的每個標題與標籤名。 */
const names = new Set();
async function controlsOf(run) {
  for (const name of await run.page.evaluate(() => fetch("/api/bootstrap").then((r) => r.json()).then((b) => [...b.nodes, ...b.tags, ...(b.tasks ?? [])].map((n) => n.title ?? n.name), () => [])).catch(() => [])) if (name) names.add(name);
  return look(run.page, [...names]);
}

async function openRun({ browser, site, viewport, video }) {
  const vp = VIEWPORTS.find((v) => v.id === viewport);
  const context = await browser.newContext({ ...contextOptions(vp), ...(video ? { recordVideo: { dir: video } } : {}) });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(site.base).origin });
  await context.route((url) => /^https?:/.test(url.protocol) && url.origin !== new URL(site.base).origin, (route) => route.abort());
  await context.addInitScript(watchChanges);
  await context.addInitScript(faults);
  const page = await context.newPage();
  const run = { context, page, phone: !!vp.mobile, errors: [], ledger: new Map(), notes: new Set(), events: 0, flaky: 0, faulted: false };
  page.on("pageerror", (e) => { const text = String(e.stack ?? e); if (!CONSOLE_OK.some(([re]) => re.test(text))) run.errors.push(text.slice(0, 500)); });
  page.on("console", (m) => { if (m.type() === "error" && !CONSOLE_OK.some(([re]) => re.test(m.text())) && !(run.faulted && /Failed to fetch|NetworkError/.test(m.text()))) run.errors.push(m.text().slice(0, 500)); });
  page.on("dialog", (d) => { run.events++; d.dismiss().catch(() => {}); });
  page.on("download", (d) => { run.events++; d.cancel().catch(() => {}); });
  page.on("filechooser", () => { run.events++; });
  context.on("page", (p) => { if (p !== page) { run.events++; p.close().catch(() => {}); } });
  run.base = site.base;
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 120_000 });
  await seedFixedData(page);
  await seedEmbeds(run);
  await openNote(run, IDS.long);
  run.notes = new Set((await stored(run)).ids);
  return run;
}

/** 兩段一模一樣的字；第二段嵌進同一則與另一則。帳本記著它們各該有幾份。只放在這支腳本自己的資料裡。 */
const DUP = "qzsame 一樣的一段";
async function seedEmbeds(run) {
  const body = `${DUP}\n\nqzmiddle 中間\n\n${DUP}`;
  await run.page.evaluate(async ([source, host, markdown, words]) => {
    const send = async (method, url, data) => {
      const r = await fetch(url, { method, headers: { "content-type": "application/json", "x-press": "own" }, body: JSON.stringify(data) });
      if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${await r.text()}`);
      return r.json();
    };
    await send("POST", "/api/nodes", { id: source, title: "兩段一樣的字", markdown });
    await send("POST", "/api/nodes", { id: host, title: "嵌入別則的一段", markdown: "qzhost 上面" });
    const { anchor_id } = await send("POST", `/api/nodes/${source}/block-links`, { source_note_id: host, at: markdown.lastIndexOf(words), seen_text: words });
    const embed = `![[兩段一樣的字#^${anchor_id}]]`;
    await send("PATCH", `/api/nodes/${host}`, { markdown: `qzhost 上面\n\n${embed}` });
    await send("PATCH", `/api/nodes/${source}`, { markdown: `${markdown}\n\nqzbelow 下面\n\n${embed}` });
  }, [EMBED_SOURCE, EMBED_HOST, body, DUP]);
  run.ledger.set("qzsame", 2).set("qzmiddle", 1).set("qzbelow", 1).set("qzhost", 1);
}

async function openNote(run, id, lens = "editor") {
  await saved(run);
  await run.page.goto(`${run.base}?view=notes&node=${id}&lens=${lens}`);
  await run.page.locator("button:visible").first().waitFor({ timeout: 60_000 });
  // 內文剛開時是唯讀的；等到真的能打字才算開好。
  if (lens === "editor") await editor(run.page).and(run.page.locator('[contenteditable="true"]')).waitFor({ timeout: 10_000 }).catch(() => {});
  await run.page.waitForTimeout(800);
}

/** 等本機副本把手上的存檔寫完、畫面上沒有排著等送的（出過事之後重試要等比較久）。等不到就照樣往下，帳本那邊會再等。 */
async function saved(run) {
  for (let i = 0; i < (run.faulted && !run.flaky ? 240 : 40); i++) {
    const unsaved = await run.page.evaluate(() => fetch("/api/browser-app/state").then((r) => r.json()).then((s) => s.unsaved || /等待同步/.test(document.body.innerText), () => true)).catch(() => true);
    if (!unsaved) return;
    await sleep(250);
  }
}

/** 存起來的筆記：id，和每一篇的標題加內文。按下去讓頁面自己重新整理時，等它開好再讀一次。 */
async function stored(run) {
  for (let i = 0; ; i++) {
    try { return await read(run); } catch (error) {
      if (i >= 5 || !/context was destroyed|navigation|Failed to fetch/i.test(String(error))) throw error;
      await ready(run);
    }
  }
}
const ready = async (run) => { await run.page.locator("button:visible").first().waitFor({ timeout: 90_000 }); await run.page.waitForTimeout(800); };
const read = (run) => run.page.evaluate(async () => {
  const boot = await (await fetch("/api/bootstrap")).json();
  const notes = await Promise.all(boot.nodes.filter((n) => !n.deleted_at).map(async (n) => {
    const r = await fetch(`/api/nodes/${n.id}`);
    if (!r.ok) return { id: n.id, text: `${n.title}\n${n.markdown ?? ""}` };
    const full = await r.json();
    return { id: n.id, text: `${full.title}\n${full.markdown ?? ""}` };
  }));
  return { ids: notes.map((n) => n.id), text: notes.map((n) => n.text).join("\n\u0000\n") };
});

// [[連結]] 裡是別則的標題：按「連結到筆記」本來就會帶進來，不算重複。
const count = (text, token) => text.replace(/!?\[\[[^\]\n]*\]\]/g, "").split(token).length - 1;
const off = (run, now) => [...run.ledger].filter(([token, want]) => count(now.text, token) !== want);

/** 帳本對存起來的內文：打進去的每個字剛好那麼多次、筆記都在。最多等 20 秒讓存檔到。 */
async function check(run) {
  await recover(run);
  // 送不出去的存檔要等下一次重試。
  const until = Date.now() + (run.faulted ? 60_000 : 20_000);
  let now;
  let wrong;
  let gone;
  do {
    await saved(run);
    now = await stored(run);
    wrong = off(run, now);
    gone = [...run.notes].filter((id) => !now.ids.includes(id));
    if (!wrong.length && !gone.length) break;
    await sleep(500);
  } while (Date.now() < until);
  if (gone.length) throw new Red("筆記不見", `沒有刪它，卻不在了：${gone.join("、")}`);
  if (wrong.length) throw new Red(wrong.some(([t, want]) => count(now.text, t) < want) ? "掉字" : "重複", wrong.map(([t, want]) => `「${t}」應有 ${want} 次，存起來的有 ${count(now.text, t)} 次`).join("；"));
  run.notes = new Set(now.ids);
  const alive = await run.page.evaluate(() => document.body.innerText.trim().length).catch(() => 0);
  const answers = async () => (await look(run.page)).some((c) => c.open);
  // A sheet that only tells something (the graph's legend) holds no control: it is left by pressing outside it, as on a phone, and then the page answers.
  const leavesSheet = async () => {
    if (!(await run.page.locator(".ui-sheet-backdrop").count())) return false;
    await run.page.mouse.click(20, 20);
    await run.page.waitForTimeout(400);
    return answers();
  };
  if (!alive || !((await answers()) || (await leavesSheet()))) throw new Red("畫面空白或卡住", run.page.url());
  if (run.errors.length) throw new Red("主控台有錯", run.errors.join("\n"));
}

/** 可能改到字的一步做完後，照存起來的重新記帳（這一步本來就准它變）。 */
async function recount(run) {
  await recover(run);
  await run.page.waitForTimeout(1500);
  await saved(run);
  // 編輯器停手 1.5 秒才存，出過事的重試更晚（量到過 5 秒）；那之前存起來的還是按之前的字，記下來之後就會被當成掉字。
  const still = run.faulted ? 12 : 4;
  let last = await stored(run);
  for (let i = 0, same = 0; i < 40 && same < still; i++) {
    await sleep(700);
    const next = await stored(run);
    same = next.text === last.text ? same + 1 : 0;
    last = next;
  }
  for (const [token] of run.ledger) {
    run.ledger.set(token, count(last.text, token));
  }
  run.notes = new Set(last.ids);
}

/** 這個工作區的另一個寫入者（另一個分頁、AI）：在某一則加一段、改掉一段或刪掉一段。被它拿掉的字，帳本跟著扣掉。 */
async function write(run, id, token, how = "append", at = 0) {
  await saved(run);
  const gone = await run.page.evaluate(async ([node, words, how, at]) => {
    const now = await (await fetch(`/api/nodes/${node}`)).json();
    const parts = (now.markdown ?? "").split("\n\n");
    // 嵌入的那一行不動，不然框就沒了。有打進去的字的段落也不動：那段可能正在被編輯，產品會照理留下它。
    const movable = parts.map((p, i) => i).filter((i) => !parts[i].includes("![[") && !/qz\d/.test(parts[i]));
    const i = movable[Math.floor(at * movable.length)];
    let removed = null;
    let last = false;
    if (how === "append" || i === undefined) parts.push(words);
    else {
      removed = parts[i];
      last = parts.lastIndexOf(removed) === i;
      if (how === "rewrite") parts[i] = words; else parts.splice(i, 1);
    }
    const r = await fetch(`/api/nodes/${node}`, { method: "PATCH", headers: { "content-type": "application/json", "x-press": "own" }, body: JSON.stringify({ markdown: parts.join("\n\n") }) });
    return r.ok ? { removed, last, how } : null;
  }, [id, token, how, at]);
  if (!gone) return;
  for (const [known, n] of run.ledger) if (gone.removed) run.ledger.set(known, n - count(gone.removed, known));
  if (gone.removed === null || gone.how === "rewrite") run.ledger.set(token, 1);
  // 嵌入框嵌的那一段（一樣的兩段裡後面那段）在別處被改掉或刪掉了。
  if (id === EMBED_SOURCE && gone.how !== "append" && gone.last && gone.removed === DUP) run.embedChanged = true;
}

const editor = (page) => page.locator(".md-editor-cm .cm-content").first();

/** 把游標放到內文某一行的尾端；畫面上沒有可打字的內文就回 false。 */
async function intoEditor(run, line) {
  const lines = editor(run.page).locator(".cm-line");
  const n = await lines.count().catch(() => 0);
  if (!n) return false;
  const target = lines.nth(Math.floor(line * n));
  try { await target.click({ timeout: 2_000, position: { x: 5, y: 5 } }); } catch { return false; }
  await run.page.keyboard.press("End");
  return run.page.evaluate(() => !!document.activeElement?.closest('.md-editor-cm .cm-content[contenteditable="true"]'));
}

const landed = (page, token) => page.waitForFunction((t) => [...document.querySelectorAll(".md-editor-cm .cm-content")].some((e) => e.textContent.includes(t)), token, { timeout: 2_000 }).then(() => true, () => false);

async function activate(run, locator) {
  if (run.phone) await locator.tap({ timeout: 2_000 });
  else await locator.click({ timeout: 2_000 });
}

/** 做一步。回傳 false＝這一步在現在的畫面做不了。`pressing` 在真的要按下控制項的那一刻叫。 */
async function perform(run, action, tally, pressing = () => {}) {
  const { page } = run;
  if (["type", "paste", "card", "sheet", "elsewhere", "undo"].includes(action.type)) run.wrote = true;
  if (action.type === "press") {
    // 同一種裡名稱撞到不按清單的那幾顆不碰。
    const wanted = async () => (await controlsOf(run)).filter((c) => c.key === action.key && !excluded(c));
    let controls = await wanted();
    // 在畫面外、或被捲動區的邊蓋住的：捲到中間再看一次。
    const below = controls.some((c) => c.open) ? null : controls.find((c) => c.why !== "停用");
    if (below) {
      await locate(page, below).evaluate((e) => e.scrollIntoView({ block: "center", inline: "nearest" }), null, { timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(100);
      controls = await wanted();
    }
    const control = controls.filter((c) => c.open)[action.nth] ?? controls.find((c) => c.open);
    if (!control) return false;
    const entry = tally.controls.get(control.key) ?? { pressed: 0, blocked: 0 };
    tally.controls.set(control.key, entry);
    const locator = page.locator(`[data-press="${control.at}"]`);
    const changesText = MAY_CHANGE_TEXT.test(control.name);
    if (changesText) await check(run);
    const view = new URL(page.url()).searchParams.get("view") ?? "notes";
    // 窮舉走回某個畫面時，沿路的這幾下按過也判過了：只按，不再判。
    if (action.quick) {
      try { await activate(run, locator); } catch { entry.blocked++; return false; }
      await page.waitForTimeout(500);
      if (changesText) await recount(run);
      return true;
    }
    const press = () => {
      // 剛寫過字時多等一下：存檔的回音（例如「剛剛修改」那行換時間）過一兩秒才到，那不是按出來的。
      const quiet = run.wrote ? 3_000 : 1_000;
      run.wrote = false;
      // 等畫面靜下來之前先等存完（故障開著時等不到）。
      return pressOnce(page, locator, { activate: () => { pressing(); return activate(run, locator); }, events: () => run.events, settle: () => (run.flaky ? null : saved(run)), quiet });
    };
    // 按之前就看：按完它常常已經不在畫面上了。
    // 表單沒填好時按送出：瀏覽器自己的提示泡泡不在頁面裡，數不到。
    const known = await locator.evaluate((e, list) => list.some((sel) => e.matches(sel)) || (e.type === "submit" && !!e.form?.matches(":invalid")),
      KNOWN_DEAD.map(([sel]) => sel), { timeout: 2_000 }).catch(() => false);
    try {
      let answered = await press();
      entry.pressed++;
      tally.pages.set(view, (tally.pages.get(view) ?? 0) + 1);
      if (!answered && shouldAnswer(control, { mayDoNothing: MAY_DO_NOTHING, known }) && (await locator.isVisible().catch(() => false))) answered = await press();
      else answered = true;
      if (!answered) {
        const what = await locator.evaluate((e) => `${e.outerHTML.slice(0, 200)}（在 ${e.closest("[role=dialog]")?.getAttribute("aria-label") ?? "頁面"} ${e.parentElement?.closest("[class]")?.className}）`).catch(() => "");
        throw new Red("按了沒反應", `${control.key}（${page.url()}）按了兩次，畫面、網址、焦點都沒變 ${what}`);
      }
    } catch (error) {
      if (error instanceof Red) throw error;
      entry.blocked++;
      return true;
    }
    if (control.role.startsWith("input-text") || control.role === "input-search" || control.role === "textarea") {
      // 別的輸入框：打一些不記帳的字（不含會叫出選單的符號）。
      await page.keyboard.type("jk mn", { delay: 5 }).catch(() => {});
    }
    if (changesText) await recount(run);
    return true;
  }
  if (action.type === "type" || action.type === "paste") {
    // 畫面上沒有內文可打（在別的頁面、面板蓋住）時，先回到一篇筆記。
    if (!(await editor(page).isVisible().catch(() => false))) await openNote(run, action.id);
    if (!(await intoEditor(run, action.line))) { tally.skipped++; return false; }
    if (action.type === "type") await page.keyboard.type(` ${action.token} `, { delay: 5 });
    else {
      await page.evaluate((t) => navigator.clipboard.writeText(t), ` ${action.token} `);
      await page.keyboard.press("Control+v");
    }
    tally.typed++;
    if (!(await landed(page, action.token))) throw new Red("打字沒出現", `游標在內文裡打了「${action.token}」，2 秒內畫面上沒有`);
    run.ledger.set(action.token, 1);
    tally.landed++;
    // 打完馬上重新整理：還沒存完的字也要在。
    if (action.reload) { await page.reload(); await ready(run); }
    return true;
  }
  if (action.type === "elsewhere") {
    await write(run, action.id, action.token, action.how, action.line);
    return true;
  }
  if (action.type === "flaky") {
    await page.evaluate((n) => sessionStorage.setItem("press-faults", JSON.stringify({ n })), action.seed);
    run.flaky = action.steps;
    run.faulted = true;
    tally.flaky++;
    return true;
  }
  if (action.type === "sheet") {
    // 開著的嵌入框裡打字，再關掉。
    const box = page.locator("textarea.embed-edit-text");
    if (!(await box.isEditable({ timeout: 1_000 }).catch(() => false))) return false;
    const shown = await box.inputValue();
    // 一樣的兩段裡，框嵌的是後面那段；前面那段（第一段）打字前後要一字不差。
    await saved(run);
    const firstPart = async () => (await run.page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}`)).json()).markdown ?? "", EMBED_SOURCE)).split("\n\n");
    const before = await firstPart();
    const guarded = run.embedChanged || before.filter((p) => p === DUP).length >= 2;
    await box.click({ timeout: 2_000 });
    await page.keyboard.press("Control+End");
    await page.keyboard.type(` ${action.token}`, { delay: 5 });
    const typed = await box.inputValue({ timeout: 1_000 }).then((v) => v.includes(action.token), () => false);
    await page.waitForTimeout(1500);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    tally.sheet++;
    // 框裡的存檔有自己的延遲：等一下再讀。
    await page.waitForTimeout(2500);
    await saved(run);
    if (guarded && (await firstPart())[0] !== before[0]) throw new Red("嵌入寫錯段", `框裡打了「${action.token}」，沒人動過的第一段卻變了`);
    // 已知 #3819：那一段在別處改掉或刪掉後，框裡打字會把舊字寫回去。這一步照存起來的記帳；修好後改成照帳本查。
    if (run.embedChanged && shown.startsWith(DUP)) await recount(run);
    else if (typed) run.ledger.set(action.token, 1);
    return true;
  }
  if (action.type === "card") {
    // 白板上雙擊一張卡片打字；打到一半，同一則可能在別處多了一段。
    await openNote(run, IDS.parent, "canvas");
    const cards = page.locator(".react-flow__node .card-node-preview");
    await cards.first().waitFor({ timeout: 8_000 }).catch(() => {});
    const n = await cards.count();
    if (!n) return false;
    const card = cards.nth(Math.floor(action.line * n));
    const id = await card.evaluate((e) => e.closest(".react-flow__node")?.getAttribute("data-id"), null, { timeout: 2_000 }).catch(() => null);
    try { await card.dblclick({ timeout: 2_000 }); } catch { return false; }
    const input = page.locator(".card-node .cm-content").first();
    if (!(await input.waitFor({ timeout: 5_000 }).then(() => true, () => false))) return false;
    await page.keyboard.press("Control+End");
    const type = async (token) => {
      tally.typed++;
      await page.keyboard.type(` ${token} `, { delay: 5 });
      if (!(await input.textContent({ timeout: 2_000 }).then((t) => t.includes(token), () => false))) throw new Red("打字沒出現", `白板卡片裡打了「${token}」，畫面上沒有`);
      run.ledger.set(token, 1);
      tally.landed++;
    };
    await type(`${action.token}a`);
    const note = NOTE_IDS.find((known) => id?.includes(known));
    if (action.elsewhere && note) {
      await page.waitForTimeout(1500);
      await write(run, note, `${action.token}e`);
      await page.waitForTimeout(1500);
      await type(`${action.token}b`);
    }
    await page.locator(".react-flow__pane").first().click({ position: { x: 8, y: 8 }, timeout: 2_000 }).catch(() => {});
    await page.waitForTimeout(500);
    return true;
  }
  if (action.type === "undo") {
    await check(run);
    if (!(await intoEditor(run, action.line))) return false;
    for (let i = 0; i < action.times; i++) await page.keyboard.press("Control+z");
    await recount(run);
    return true;
  }
  if (action.type === "drag") {
    const lines = editor(page).locator(".cm-line");
    const n = await lines.count().catch(() => 0);
    if (n < 2 || run.phone) return false;
    const from = await lines.nth(Math.floor(action.from * n)).boundingBox().catch(() => null);
    if (!from) return false;
    await page.mouse.move(from.x + 10, from.y + from.height / 2);
    const handle = page.locator(".md-paragraph-handle").first();
    const at = await handle.boundingBox({ timeout: 1_000 }).catch(() => null);
    const to = await lines.nth(Math.floor(action.to * n)).boundingBox().catch(() => null);
    if (!at || !to) return false;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 20, to.y + to.height - 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    return true;
  }
  if (action.type === "note") { await openNote(run, action.id, action.lens); return true; }
  if (action.type === "view") {
    await saved(run);
    await page.goto(`${run.base}?view=${action.view}`);
    await page.locator("button:visible").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    return true;
  }
  if (action.type === "reload") { await page.reload(); await page.locator("button:visible").first().waitFor({ timeout: 90_000 }); await page.waitForTimeout(800); return true; }
  if (action.type === "escape") { await page.keyboard.press("Escape"); await page.waitForTimeout(200); return true; }
  throw new Error(`unknown action ${action.type}`);
}

/** 下一步做什麼。控制項從現在的畫面找，按得少的比較常被選到。 */
async function choose(run, rng, tally, step, previous) {
  // 隨機走只挑眼前按得到的；畫面外和停用的不算看到。
  const controls = (await controlsOf(run)).filter((c) => !c.offscreen && c.why !== "停用");
  const open = controls.filter((c) => c.open && !excluded(c));
  for (const c of controls) if (!tally.seen.has(c.key) && !excluded(c)) tally.seen.set(c.key, c.screen);
  for (const c of controls.filter((x) => !x.open)) {
    const entry = tally.controls.get(c.key) ?? { pressed: 0, blocked: 0 };
    entry.blocked++;
    tally.controls.set(c.key, entry);
  }
  // 剛換到一個頁面，下一步一定在那裡按一個。
  const note = `qz${step}w${Math.floor(rng() * 1e6)}`;
  const how = ["append", "rewrite", "delete"][Math.floor(rng() * 3)];
  // 嵌入框開著：多半在裡面打字，或別處動到它嵌的那一則。
  if (controls.some((c) => c.open && c.role === "embed-text")) {
    const pick = rng();
    if (pick < 0.35) return { type: "sheet", token: `qz${step}s${Math.floor(rng() * 1e6)}` };
    if (pick < 0.65 && !run.flaky) return { type: "elsewhere", id: EMBED_SOURCE, token: note, how: how === "append" ? "delete" : how, line: rng() };
  }
  // 出事的那段時間，人多半還在打字。
  if (run.flaky && previous?.type !== "view" && rng() < 0.5) return { type: "type", reload: rng() < 0.15, line: rng(), id: NOTE_IDS[Math.floor(rng() * NOTE_IDS.length)], token: `qz${step}f${Math.floor(rng() * 1e6)}` };
  const roll = previous?.type === "view" && open.length ? 0.5 : rng();
  const line = rng();
  const id = NOTE_IDS[Math.floor(rng() * NOTE_IDS.length)];
  // 畫面上沒有內文可打（在別的頁面、面板蓋住）時，先回到一篇筆記。
  if (roll < 0.24 && !(await editor(run.page).isVisible().catch(() => false))) return { type: "note", id: NOTE_IDS[Math.floor(line * NOTE_IDS.length)] };
  // 0.42 以上本來是按控制項；切出一小段給白板卡片與別處的寫入。
  // 故障開著時不從別處寫、不動白板：兩邊同時改會變成衝突，另一版不在內文裡，帳本讀不到。
  if (roll >= 0.93 && !run.flaky) return { type: "card", line, elsewhere: rng() < 0.6, token: `qz${step}c${Math.floor(rng() * 1e6)}` };
  if (roll >= 0.89 && !run.flaky) return { type: "elsewhere", id, token: note, how, line };
  if (roll >= 0.85 && !run.flaky) return { type: "flaky", seed: 1 + Math.floor(rng() * 2 ** 30), steps: 4 + Math.floor(rng() * 10) };
  if (roll < 0.16) return { type: "type", reload: rng() < 0.2, line, id, token: `qz${step}x${Math.floor(rng() * 1e6)}` };
  if (roll < 0.2) return { type: "paste", line, id, token: `qz${step}p${Math.floor(rng() * 1e6)}` };
  if (roll < 0.24) return { type: "undo", line, times: 1 + Math.floor(rng() * 3) };
  if (roll < 0.28) return { type: "drag", from: line, to: rng() };
  // 換到按得最少的主要頁面。
  if (roll < 0.32) return { type: "view", view: [...MAIN_PAGES].sort((a, b) => (tally.pages.get(a) ?? 0) - (tally.pages.get(b) ?? 0))[0] };
  if (roll < 0.35) return { type: "note", id };
  if (roll < 0.37) return { type: "reload" };
  if (roll < 0.42 || !open.length) return { type: "escape" };
  // 嵌入只在少數幾則上，又會開出另一個編輯框：加重，才輪得到它。
  const weights = open.map((c) => (c.role === "embed" ? 10 : 1) / (1 + (tally.controls.get(c.key)?.pressed ?? 0)) ** 2);
  let at = rng() * weights.reduce((a, b) => a + b, 0);
  let i = 0;
  while (i < open.length - 1 && (at -= weights[i]) > 0) i++;
  return { type: "press", key: open[i].key, nth: open.slice(0, i).filter((c) => c.key === open[i].key).length };
}

const newTally = () => ({ controls: new Map(), pages: new Map(), seen: new Map(), typed: 0, landed: 0, skipped: 0, flaky: 0, sheet: 0 });

/** 走一輪：先照 `actions` 做；有 `rng` 就接著在時間與步數內隨機走。回 `{ red, step, actions }`。 */
async function walk({ browser, site, viewport, actions = null, deadline = Infinity, rng = null, tally = newTally(), video = null }) {
  const done = [];
  let red = null;
  let run = null;
  try {
    run = await openRun({ browser, site, viewport, video });
    for (let step = 1; step <= (rng ? maxSteps : actions.length) && Date.now() < deadline; step++) {
      const action = actions?.[step - 1] ?? await choose(run, rng, tally, step, done.at(-1));
      done.push(action);
      if (process.env.PRESS_DEBUG) console.log(`      ${step} ${Date.now() % 1e7} ${JSON.stringify(action)}`);
      await perform(run, action, tally);
      if (run.errors.length) throw new Red("主控台有錯", run.errors.join("\n"));
      if (run.flaky > 1) run.flaky--;
      else if (run.flaky) await recover(run);
      if (step % 5 === 0 && !run.flaky) await check(run);
    }
    await check(run);
  } catch (error) {
    red = error instanceof Red ? error : new Red("這一步做不完", String(error.stack ?? error).split("\n").slice(0, 3).join(" "));
    if (video) await run?.page.screenshot({ path: join(video, "red.png") }).catch(() => {});
  }
  await run?.context.close();
  return { red, step: done.length, actions: done };
}

/** 一段一段拿掉，留下還是同一種紅的清單。 */
async function shrink({ browser, site, viewport, actions, kind, deadline }) {
  let best = actions;
  // 多半只需要最後幾步：先從尾巴往前試。
  for (let n = 1; n < actions.length && Date.now() < deadline; n *= 2) {
    const result = await walk({ browser, site, viewport, actions: actions.slice(-n), deadline });
    if (result.red?.kind === kind) { best = result.actions; break; }
  }
  for (let size = Math.ceil(best.length / 2); size >= 1 && Date.now() < deadline; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.length && Date.now() < deadline;) {
      const trial = [...best.slice(0, at), ...best.slice(at + size)];
      const result = trial.length ? await walk({ browser, site, viewport, actions: trial, deadline }) : { red: null };
      if (result.red?.kind === kind) best = result.actions; else at += size;
    }
  }
  return best;
}

/** 窮舉的起點；別的畫面從這裡按得到。 */
const STARTS = [
  [{ type: "note", id: IDS.long }],
  [{ type: "note", id: IDS.parent, lens: "canvas" }],
  [{ type: "note", id: IDS.slidesNote, lens: "slides" }],
  [{ type: "note", id: IDS.taskNote }],
  [{ type: "note", id: EMBED_HOST }],
  ...MAIN_PAGES.filter((view) => view !== "notes").map((view) => [{ type: "view", view }]),
];

/** 按一下有沒有留下資料：事件流水號、帳號偏好。變了就整個重開，不讓它影響下一顆。
 *  只存在這台的（面板開合、上次位置）不用重開：走下一條路之前放回剛開好時的樣子。 */
const trace = (run) => run.page.evaluate(async () => {
  const boot = await (await fetch("/api/bootstrap")).json();
  return JSON.stringify([boot.last_event_id, await (await fetch("/api/me/prefs")).text()]);
}).catch(() => null);
const settings = (run) => run.page.evaluate(() => Object.entries(localStorage)).catch(() => null);
const putBack = (run, entries) => run.page.evaluate((list) => {
  localStorage.clear();
  sessionStorage.clear();
  for (const [key, value] of list) localStorage.setItem(key, value);
}, entries);

/** 窮舉（lib/pressExplore.mjs）用的手腳：一步一步照 perform 做，紅的條件和隨機走同一套。 */
function driver({ browser, site, viewport, tally }) {
  let run = null;
  let dirty = false;
  // 開一個乾淨的要十秒上下。
  const spares = standby(() => openRun({ browser, site, viewport }).then(async (r) => ({ r, clean: await settings(r) })));
  let clean = null;
  const drop = async () => { await run?.context.close().catch(() => {}); run = null; dirty = false; };
  const close = async () => {
    await drop();
    const last = await spares.drain();
    await last?.r.context.close().catch(() => {});
  };
  const step = async (action, pressing) => {
    const done = await perform(run, action, tally, pressing);
    if (run.errors.length) throw new Red("主控台有錯", run.errors.join("\n"));
    return done;
  };
  const asRed = (error) => (error instanceof Red ? error : new Red("這一步做不完", String(error.stack ?? error).split("\n").slice(0, 3).join(" ")));
  const guard = async (work) => {
    try { return await work(); } catch (error) { throw asRed(error); }
  };
  return {
    close,
    failed: drop,
    replay: (path) => guard(async () => {
      if (dirty || run?.errors.length) await drop();
      if (!run) {
        ({ r: run, clean } = await spares.take());
      } else {
        await saved(run);
        await putBack(run, clean);
      }
      const before = await trace(run);
      for (const action of path) if (!(await step({ ...action, quick: true }))) { dirty = true; return false; }
      // 起點只是開一頁；路上按過東西才可能留下什麼。
      if (path.length > 1 && (await trace(run)) !== before) dirty = true;
      return true;
    }),
    list: () => controlsOf(run),
    press: async (key) => {
      let touched = false;
      try {
        const before = await trace(run);
        const blocked = tally.controls.get(key)?.blocked ?? 0;
        if (!(await step({ type: "press", key, nth: 0 }, () => { touched = true; }))) return "gone";
        if ((tally.controls.get(key)?.blocked ?? 0) > blocked) return "blocked";
        await check(run);
        const after = await trace(run);
        if (!before || after !== before) dirty = true;
        return "pressed";
      } catch (error) {
        if (!touched) throw asRed(error);
        return { bad: asRed(error) };
      }
    },
  };
}

/** 印一個紅的：清單寫檔、重播一次附錄影。`search` 時先把清單縮短（窮舉來的本來就是最短的路）。 */
async function report({ browser, site, viewport, red, actions, dir, search }) {
  mkdirSync(dir, { recursive: true });
  const write = (list) => writeFileSync(join(dir, "replay.json"), JSON.stringify({ seed, viewport, kind: red.kind, actions: list }, null, 1));
  write(actions);
  const shortest = search ? await shrink({ browser, site, viewport, actions, kind: red.kind, deadline: Date.now() + shrinkMinutes * 60_000 }) : actions;
  write(shortest);
  const again = await walk({ browser, site, viewport, actions: shortest, video: dir, deadline: Date.now() + shrinkMinutes * 60_000 });
  console.log(`最短重放清單（${shortest.length} 步，重播${again.red ? `仍然紅：${again.red.message}` : "這次沒有紅"}）：\n${shortest.map((a, i) => `  ${i + 1}. ${JSON.stringify(a)}`).join("\n")}`);
  console.log(`清單與錄影：${dir}　重播：node e2e/browser-app/pressAnything.mjs --replay ${join(dir, "replay.json")}`);
}

const readHistory = () => {
  try { return JSON.parse(readFileSync(historyFile, "utf8")); } catch { return { run: 0, pressed: {} }; }
};

mkdirSync(out, { recursive: true });
const site = await serve(dist);
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  the browser could not be started: ${String(error.message).split("\n")[0]}`);
  site.close();
  process.exit(2);
}
const replay = replayFile ? JSON.parse(readFileSync(replayFile, "utf8")) : null;
const rounds = replay ? [replay.viewport] : [["desktop", "1280"], ["phone", "pixel5"]].filter(([name]) => !only || only === name).map(([, id]) => id);
console.log(`[seed] PROPS_SEED=${seed} (replay this run: PROPS_SEED=${seed})`);
console.log(`不按的控制項：\n${EXCLUDED.map(([re, why]) => `  ${re}  ${why}`).join("\n")}`);
let failed = 0;
const history = historyFile ? readHistory() : { run: 0, pressed: {} };
const thisRun = history.run + 1;
const totals = { pressed: 0, known: 0 };
const lists = {};
for (const [index, viewport] of rounds.entries()) {
  const tally = newTally();
  const rng = random(seed + index);
  const started = Date.now();
  const share = (minutes * 60_000) / rounds.length;
  let prefix = replay?.actions;
  if (!replay && exploreShare > 0) {
    const hands = driver({ browser, site, viewport, tally });
    const seen = await explore(hands, {
      starts: STARTS, shard, deadline: started + share * exploreShare,
      stepFor: (key) => ({ type: "press", key, nth: 0 }),
      excluded,
      history: new Map(Object.entries(history.pressed).filter(([k]) => k.startsWith(`${viewport}|`)).map(([k, v]) => [k.slice(viewport.length + 1), v])),
    });
    await hands.close();
    const kinds = [...seen.kinds.values()];
    // 按得到的算分母：不按的和別台按的不算。
    const mine = counted(kinds);
    const pressed = mine.filter((k) => k.pressed);
    totals.pressed += pressed.length;
    totals.known += mine.length;
    for (const k of pressed) history.pressed[`${viewport}|${k.key}`] = thisRun;
    const missed = kinds.filter((k) => !k.pressed && k.why !== "別台按");
    lists[viewport] = { pressed: pressed.map((k) => k.key), never: Object.fromEntries(missed.map((k) => [k.key, k.why])) };
    console.log(`\n== ${viewport} 窮舉（第 ${shard[0]}/${shard[1]} 台）：按到 ${pressed.length}／${mine.length} 種，${Math.round((Date.now() - started) / 1000)} 秒`);
    console.log(`按到的：\n${pressed.map((k) => `  ${k.key}`).join("\n")}`);
    console.log(`沒按到的與原因：\n${missed.map((k) => `  ${k.key}（${k.screen}）：${k.why}`).join("\n") || "  無"}`);
    const told = new Set();
    for (const { error, path } of seen.reds) {
      const same = `${error.kind} ${path.at(-1)?.key}`;
      if (told.has(same)) continue;
      told.add(same);
      failed++;
      console.log(`FAIL  ${viewport} 窮舉 ${error.message}\n走法：${JSON.stringify(path)}`);
      // 錄影很花時間：前幾個附，其餘上面的走法就能重播。
      if (told.size <= 3) await report({ browser, site, viewport, red: error, actions: path, dir: join(out, `${viewport}-explore-${told.size}`), search: false });
    }
    // 接著隨機走：從走到過的狀態挑一個。只在前 40 個裡挑，快慢不同的機器同一個種子才挑到同一個。
    const from = seen.visited.slice(0, 40);
    prefix = from[Math.floor(rng() * from.length)];
    tally.controls.clear();
    for (const k of pressed) tally.controls.set(k.key, { pressed: 1, blocked: 0 });
  }
  const walked = Date.now();
  const result = await walk({ browser, site, viewport, tally, actions: prefix, rng: replay ? null : rng, deadline: replay ? started + share : Math.max(started + share, walked + 30_000) });
  console.log(`\n== ${viewport}：${result.step} 步，${Math.round((Date.now() - walked) / 1000)} 秒`);
  const rows = [...tally.controls].sort((a, b) => b[1].pressed - a[1].pressed);
  console.log(`按到的控制項（按到次數／看得到但被蓋住或按失敗的次數）：\n${rows.filter(([, v]) => v.pressed).map(([k, v]) => `  ${k} ${v.pressed}／${v.blocked}`).join("\n")}`);
  const never = new Map();
  for (const [key, screen] of tally.seen) if (!tally.controls.get(key)?.pressed) never.set(screen, [...(never.get(screen) ?? []), key]);
  console.log(`看得到但整輪一次都沒按到（照畫面）：\n${[...never].map(([screen, keys]) => `  ${screen}（${keys.length}）：${keys.join("、")}`).join("\n") || "  無"}`);
  console.log(`各頁面按到的次數：${[...tally.pages].map(([k, v]) => `${k} ${v}`).join("、")}`);
  console.log(`打字與貼上 ${tally.typed} 次，進了內文 ${tally.landed} 次，內文不能打字而跳過 ${tally.skipped} 次；故障開了 ${tally.flaky} 次；嵌入框打字 ${tally.sheet} 次`);
  // 主要頁面的覆蓋只在走得夠久時才算得準。
  const missed = !replay && !result.red && result.step >= 100 ? MAIN_PAGES.filter((p) => !tally.pages.get(p)) : [];
  if (!replay && !result.red && result.step < 100) console.log(`沒檢查「主要頁面都按過」：只走了 ${result.step} 步（要 100 步）`);
  if (missed.length) console.log(`注意：這一輪沒輪到的主要頁面：${missed.join("、")}`);
  // 5：內文打不進去而跳過的步驟要算得出來；整輪一次都沒打進去就紅。
  if (!replay && !result.red && result.step >= 15 && !tally.landed) { failed++; console.log(`FAIL  ${viewport} 整輪一次都沒打進內文（跳過 ${tally.skipped} 次）`); continue; }
  if (!result.red) { console.log(`PASS  ${viewport}`); continue; }
  failed++;
  console.log(`FAIL  ${viewport} 第 ${result.step} 步 ${result.red.message}`);
  await report({ browser, site, viewport, red: result.red, actions: result.actions, dir: join(out, viewport), search: !replay });
}
if (historyFile && !replay) {
  mkdirSync(dirname(resolve(historyFile)), { recursive: true });
  writeFileSync(historyFile, JSON.stringify({ run: thisRun, pressed: history.pressed }, null, 1));
}
if (totals.known) {
  writeFileSync(join(out, "kinds.json"), JSON.stringify(lists, null, 1));
  console.log(`\n窮舉共按到 ${totals.pressed}／${totals.known} 種（${Math.round((100 * totals.pressed) / totals.known)}%）；清單在 ${join(out, "kinds.json")}`);
}
await browser.close();
site.close();
process.exit(failed ? 1 : 0);
