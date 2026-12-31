#!/usr/bin/env node
// 亂按的窮舉自己的測試：一頁假的畫面（選單裡的選單、按了換頁、按了自己消失、兩顆同名、一顆按了沒反應、一顆按了丟錯），
// 和名稱換成代稱的規則。不需要建置。  node e2e/browser-app/pressWalk.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { playwright } from "../layout-audit/env.mjs";
import { kindName, locate, look, pressOnce, shouldAnswer, watchChanges } from "./lib/pressControls.mjs";
import { counted, explore, hash, standby } from "./lib/pressExplore.mjs";

const PAGE = `<!doctype html><meta charset="utf-8"><title>fake</title><body>
<nav class="bar"><button class="menu">選單</button><a href="?page=two" class="go">換頁</a><button class="vanish">按了自己消失</button></nav>
<div class="left"><button class="same">同名</button></div><div class="right"><button class="same">同名</button></div>
<button class="dead">壞掉沒反應</button><button class="boom" id="boom">壞掉會丟錯</button><button class="off" disabled>停用的</button>
<div style="height:60px;overflow:auto"><div style="height:200px"></div><button class="deep">捲下去才有</button></div>
<div id="out"></div>
<script>
const say = (text) => { document.getElementById("out").textContent += text + ";"; };
const add = (parent, cls, text, then) => { const b = document.createElement("button"); b.className = cls; b.textContent = text; b.onclick = then; parent.append(b); return b; };
document.querySelector(".menu").onclick = () => {
  const menu = document.createElement("div"); menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "第一層"); document.body.append(menu);
  add(menu, "sub", "子選單", () => { const inner = document.createElement("div"); inner.setAttribute("role", "menu"); inner.setAttribute("aria-label", "第二層"); menu.append(inner); add(inner, "leaf", "最裡面", () => say("leaf")); });
};
if (location.search.includes("page=two")) add(document.body, "only", "第二頁才有", () => say("two"));
document.querySelector(".vanish").onclick = (e) => e.target.remove();
for (const b of document.querySelectorAll(".same")) b.onclick = () => say("same");
document.querySelector(".deep").onclick = () => say("deep");
document.getElementById("boom").onclick = () => { say("boom"); throw new Error("boom"); };
</script>`;

// ── 名稱換成代稱：同類併，不同功能不併 ──
const values = ["讀書筆記", "快速上手", "任務"];
const same = (a, b) => assert.equal(kindName(a, values), kindName(b, values), `${a} 和 ${b} 是同一種`);
const apart = (a, b) => assert.notEqual(kindName(a, values), kindName(b, values), `${a} 和 ${b} 不是同一種`);
same("打開 讀書筆記", "打開 快速上手");
same("從此筆記移除 #讀書筆記", "從此筆記移除 #任務");
same("把「寫下第一則」標為完成", "把「逛一圈」標為完成");
same("12月3日，打開這一天", "12月31日，打開這一天");
same("3 分鐘前修改", "剛剛修改");
same("還有 6 個隱藏的標籤", "還有 12 個隱藏的標籤");
apart("打開 讀書筆記", "刪除 讀書筆記");
apart("新增任務", "新增筆記");
apart("上一週", "下一週");
apart("把「甲」標為完成", "把「甲」排到今天");

// ── 走訪的記帳（假的手腳，不開瀏覽器） ──
/** A、B、C 三顆；`broken` 是只按過 A 的時候接下來幾次走路會丟錯，`press` 是按下去的回報。 */
async function books({ broken = 0, press = () => "pressed" }) {
  const clicked = [];
  let breaks = broken;
  const result = await explore({
    replay: async () => { if (clicked.length === 1 && breaks) { breaks--; throw new Error("路上壞了"); } return true; },
    list: async () => ["A", "B", "C"].map((key) => ({ key, open: true, why: null })),
    press: async (key) => { clicked.push(key); return press(key); },
    failed: async () => {},
  }, { starts: [[{ type: "open" }]], stepFor: (key) => ({ type: "press", key }) });
  return { clicked, pressed: [...result.kinds.values()].map((k) => k.pressed), reds: result.reds.map((r) => r.error.message) };
}
// 路一直壞：B、C 都沒按到。只壞一次：從另一條路按到。
assert.deepEqual(await books({ broken: Infinity }), { clicked: ["A"], pressed: [1, 0, 0], reds: Array(4).fill("路上壞了") }, "還沒按就出錯的不算按過");
assert.deepEqual(await books({ broken: 1 }), { clicked: ["A", "B", "C"], pressed: [1, 1, 1], reds: ["路上壞了"] }, "走不到就試別條路");
assert.deepEqual(
  await books({ press: (key) => (key === "C" ? { bad: new Error("按出毛病") } : "pressed") }),
  { clicked: ["A", "B", "C"], pressed: [1, 1, 1], reds: ["按出毛病"] },
  "按出毛病的算按過，不再按",
);
{
  let opened = 0;
  const spares = standby(async () => { if (++opened === 2) throw new Error("開不起來"); return opened; });
  assert.equal(await spares.take(), 1);
  await assert.rejects(spares.take(), /開不起來/);
  assert.equal(await spares.take(), 3, "開失敗的丟掉，下一次重開");
}
assert.deepEqual(
  counted([{ key: "按的" }, { key: "不按", excluded: "原因" }, { key: "別台", theirs: true }]).map((k) => k.key),
  ["按的"], "分母不含不按的與別台按的",
);

// ── 走訪 ──
const server = createServer((_, response) => { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(PAGE); });
await new Promise((done) => server.listen(0, done));
const base = `http://localhost:${server.address().port}/`;
const browser = await playwright.chromium.launch();

function fake() {
  let context = null;
  let page = null;
  const errors = [];
  const pressed = [];
  const open = async () => {
    context = await browser.newContext();
    await context.addInitScript(watchChanges);
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
  };
  const act = async (key) => {
    let controls = (await look(page)).filter((c) => c.key === key);
    if (!controls.some((c) => c.open) && controls[0]) {
      await locate(page, controls[0]).evaluate((e) => e.scrollIntoView({ block: "center" }));
      controls = (await look(page)).filter((c) => c.key === key);
    }
    const control = controls.find((c) => c.open);
    if (!control) return "gone";
    const locator = page.locator(`[data-press="${control.at}"]`);
    const before = errors.length;
    const answered = await pressOnce(page, locator, { quiet: 100 });
    pressed.push(key);
    if (errors.length > before) throw new Error(`丟錯 ${key}`);
    if (!answered && shouldAnswer(control, { mayDoNothing: /^$/ })) throw new Error(`沒反應 ${key}`);
    return "pressed";
  };
  // 按下去之後才丟的是按出毛病。
  const press = async (key) => {
    const before = pressed.length;
    try { return await act(key); } catch (error) {
      if (pressed.length === before) throw error;
      return { bad: error };
    }
  };
  return {
    pressed,
    async replay(path) {
      await context?.close();
      await open();
      for (const action of path) {
        if (action.type === "open") await page.goto(base);
        else if ((await act(action.key)) !== "pressed") return false;
      }
      // 路上的那幾下不算。
      pressed.splice(pressed.length - (path.length - 1), path.length - 1);
      return true;
    },
    list: () => look(page),
    press,
    failed: async () => { errors.length = 0; },
  };
}

const settings = { starts: [[{ type: "open" }]], stepFor: (key) => ({ type: "press", key }) };
try {
  const hands = fake();
  const result = await explore(hands, settings);
  const names = [...result.kinds.keys()].join("\n");
  for (const wanted of ["選單", "子選單", "最裡面", "換頁", "第二頁才有", "按了自己消失", "捲下去才有", "壞掉沒反應", "壞掉會丟錯"]) {
    const kind = [...result.kinds.values()].find((k) => k.key.includes(`「${wanted}」`));
    assert.equal(kind?.pressed, 1, `「${wanted}」要剛好按一次\n${names}`);
  }
  const twins = [...result.kinds.values()].filter((k) => k.key.includes("「同名」"));
  assert.deepEqual(twins.map((k) => k.pressed), [1, 1], "兩顆同名的各按一次");
  assert.equal([...result.kinds.values()].find((k) => k.key.includes("停用的")).why, "停用");
  assert.deepEqual(result.reds.map((r) => r.error.message.slice(0, 3)).sort(), ["丟錯 ", "沒反應"], "兩顆壞的都抓到，沒有別的");
  assert.equal(new Set(hands.pressed).size, hands.pressed.length, "每一顆一次");

  // 分台：起點上的分給各台、不重複，合起來一顆不漏。
  const parts = [];
  for (let i = 1; i <= 3; i++) parts.push(await explore(fake(), { ...settings, shard: [i, 3] }));
  const done = parts.flatMap((p) => [...p.kinds.values()].filter((k) => k.pressed).map((k) => k.key));
  assert.deepEqual([...new Set(done)].sort(), [...result.kinds.values()].filter((k) => k.pressed).map((k) => k.key).sort(), "三台合起來和一台一樣");
  assert.equal(done.length, new Set(done).size, "沒有兩台按到同一顆");
  assert.equal(hash("x"), hash("x"));

  // 同一種裡第一顆名稱撞到不按的字，後面可以按的那顆還是要讓這一種被按。
  let sightings = 0;
  const late = await explore(fake(), { ...settings, excluded: (c) => (c.key.includes("「換頁」") && sightings++ === 0 ? "第一次看到的名稱撞到" : null) });
  assert.equal([...late.kinds.values()].find((k) => k.key.includes("「換頁」")).pressed, 1);

  // 上次按過的排後面。
  const roots = [...result.kinds.values()].filter((k) => k.pressed).map((k) => k.key);
  const fresh = roots.find((k) => k.includes("「換頁」"));
  const again = fake();
  await explore(again, { ...settings, history: new Map(roots.filter((k) => k !== fresh).map((k) => [k, 1])) });
  assert.equal(again.pressed[0], fresh, "沒按過的先");
  console.log("PASS  窮舉走訪與名稱規則");
} finally {
  await browser.close();
  server.close();
}
