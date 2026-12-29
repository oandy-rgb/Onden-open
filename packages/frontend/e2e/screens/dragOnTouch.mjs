// 手機與平板上搬動段落：游標那一段旁邊的把手停著、按住浮起、拖出落點空位、放手；鍵盤開著時拖到格式列上緣會自己捲。
// 鍵盤是假的（縮 visualViewport、蓋一塊灰色），模擬不是實機。桌面那一步看滑鼠把手：拖回原處時不再露出來。

const NOTE = "開頭的短段落。\n\n第二個段落。\n\n- 清單一\n- 清單二\n\n| 菜 | 價 |\n| - | - |\n| 麵 | 80 |\n\n最後一段。";
const line = (page, text) => page.locator(".cm-content > .cm-line", { hasText: text }).first();
const grip = (page) => page.locator(".cm-block-grip");
const LONG = Array.from({ length: 120 }, (_, i) => `長筆記的第 ${i + 1} 段。`).join("\n\n");
/** Takes about half of the 844 high phone, so the formatting row's top sits above the middle of the window. */
const KEYBOARD = 420;
const fingers = new WeakMap();
async function finger(page, type, at) {
  if (!fingers.has(page)) fingers.set(page, await page.context().newCDPSession(page));
  await fingers.get(page).send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at.x, y: at.y, id: 1 }] : [] });
}
const middle = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
/** A finger down on the grip, still, long enough for the part to lift. */
async function holdGrip(page) {
  const from = await middle(grip(page));
  await finger(page, "touchStart", from);
  await page.waitForTimeout(450);
  await page.locator("body.cm-block-dragging").waitFor();
  return from;
}
async function moveUnder(page, from, words) {
  const box = await line(page, words).boundingBox();
  for (let i = 1; i <= 6; i++) await finger(page, "touchMove", { x: from.x, y: from.y + ((box.y + box.height - from.y) * i) / 6 });
  await page.locator(".cm-block-slot").waitFor();
}
/** A new note from `markdown`, opened once it is saved. */
async function openNote(page, base, title, markdown, first) {
  const id = await page.evaluate(async ([name, text]) => {
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: name, markdown: text }) });
    return (await r.json()).id;
  }, [title, markdown]);
  for (let i = 0; i < 60; i++) {
    const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
    if (!state.unsaved && state.lastSavedAt !== null) break;
    await page.waitForTimeout(400);
  }
  await page.goto(`${base}?view=notes&node=${id}`);
  await line(page, first).waitFor({ timeout: 60_000 });
}
/** Tap the line until its grip shows: a note just opened may still take the focus back from the first tap. */
async function tapForGrip(page, words) {
  for (let i = 0; i < 4; i++) {
    await line(page, words).tap();
    if (await grip(page).waitFor({ timeout: 2_000 }).then(() => true, () => false)) return;
  }
  await grip(page).waitFor();
}
/** How many times a script wrote the page's selection since this was set up: Android drops its handles at a write. */
const watchSelection = (page) => page.evaluate(() => {
  window.__writes = 0;
  for (const name of ["addRange", "removeAllRanges", "collapse", "extend", "setBaseAndExtent", "setPosition"]) {
    const real = Selection.prototype[name];
    Selection.prototype[name] = function (...args) { window.__writes++; return real.apply(this, args); };
  }
});

const phone = (name, run) => [name, async (page, ctx) => { if (ctx.phone) await run(page, ctx); }, { still: "桌面沒有這支把手" }];
const desktop = (name, run) => [name, async (page, ctx) => { if (!ctx.phone) await run(page, ctx); }, { still: "手機沒有滑鼠把手；桌面那支拖回原處時本來就該不見" }];

export default {
  name: "手機拖段落",
  open: "?view=notes",
  steps: [
    ["打開筆記", (page, { base }) => openNote(page, base, "拖動示範", NOTE, "開頭的短段落")],
    phone("點段落：旁邊出現把手（停著）", async (page) => {
      await line(page, "開頭的短段落").tap();
      await grip(page).waitFor();
    }),
    phone("按住把手：段落浮起", async (page) => {
      await watchSelection(page);
      await holdGrip(page);
    }),
    phone("往下拖：讓出空位", async (page) => { await moveUnder(page, await middle(grip(page)), "第二個段落"); }),
    phone("放手：段落在那裡，鍵盤列還在", async (page) => {
      await finger(page, "touchEnd");
      await grip(page).waitFor();
      const lines = await page.locator(".cm-content > .cm-line").allTextContents();
      if (lines.filter(Boolean)[0] !== "第二個段落。") throw new Error(`沒有搬過去：${lines.join("／")}`);
      if (!(await page.locator("[data-keyboard-bar]").count())) throw new Error("鍵盤列不見了（編輯器失焦）");
    }),
    phone("點清單項目：把手跟過去，沒有寫過選取", async (page) => {
      await watchSelection(page);
      // Only the grip's own doing is counted: the caret is moved by the tap itself, which the browser writes.
      await line(page, "清單二").tap();
      await page.evaluate(() => { window.__writes = 0; });
      await grip(page).waitFor();
      const writes = await page.evaluate(() => window.__writes);
      if (writes !== 0) throw new Error(`把手出現時寫了 ${writes} 次選取`);
    }),
    phone("組字後送出同樣的字：把手回來", async (page) => {
      await tapForGrip(page, "清單二");
      if (!(await page.evaluate(() => "editContext" in document.querySelector(".cm-content") && !!document.querySelector(".cm-content").editContext))) throw new Error("這個模擬沒有用 EditContext，測不到手機的情形");
      const ime = await page.context().newCDPSession(page);
      await ime.send("Input.imeSetComposition", { text: "hello", selectionStart: 5, selectionEnd: 5 });
      await page.waitForTimeout(700);
      await ime.send("Input.insertText", { text: "hello" });
      await grip(page).waitFor({ timeout: 3_000 });
    }),
    phone("鍵盤開著：格式列在半個畫面上下", async (page, { base }) => {
      await openNote(page, base, "長筆記", LONG, "長筆記的第 1 段");
      await tapForGrip(page, "長筆記的第 2 段");
      await page.evaluate((keyboard) => {
        const full = window.innerHeight;
        Object.defineProperty(window.visualViewport, "height", { get: () => full - keyboard, configurable: true });
        window.visualViewport.dispatchEvent(new Event("resize"));
        const cover = document.body.appendChild(document.createElement("div"));
        cover.id = "fake-keyboard";
        cover.textContent = "（模擬的鍵盤）";
        cover.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${keyboard}px;background:#bbb;z-index:9999;text-align:center;pointer-events:none`;
      }, KEYBOARD);
      await page.waitForTimeout(600);
      await grip(page).waitFor();
    }),
    phone("鍵盤開著：拖到格式列上緣，筆記自己往下捲", async (page) => {
      const from = await holdGrip(page);
      const bar = await page.locator("[data-keyboard-bar]").boundingBox();
      const top = () => line(page, "長筆記的第 5 段").evaluate((el) => el.getBoundingClientRect().top);
      const before = await top();
      for (let i = 1; i <= 6; i++) await finger(page, "touchMove", { x: from.x, y: from.y + ((bar.y - 12 - from.y) * i) / 6 });
      await page.waitForTimeout(600);
      const after = await top().catch(() => -Infinity); // scrolled so far that it is no longer drawn
      if (!(after < before - 40)) throw new Error(`格式列上緣 ${bar.y.toFixed(0)}，手指停在它上面，筆記沒有捲（${before.toFixed(0)} → ${after.toFixed(0)}）`);
      // Away from both edges, and the scrolling over: a shot taken mid-scroll shows a gap under the top bar.
      await finger(page, "touchMove", { x: from.x, y: bar.y / 2 });
      await page.locator(".cm-block-slot").waitFor();
      await page.waitForTimeout(600);
    }),
    phone("平板直向：點段落，把手停著", async (page, { base }) => {
      await finger(page, "touchEnd");
      await page.evaluate(() => { delete window.visualViewport.height; document.getElementById("fake-keyboard")?.remove(); });
      await page.setViewportSize({ width: 820, height: 1180 });
      await openNote(page, base, "平板拖動示範", NOTE, "開頭的短段落");
      await tapForGrip(page, "開頭的短段落");
    }),
    phone("平板直向：按住浮起", async (page) => { await holdGrip(page); }),
    phone("平板直向：讓出空位", async (page) => { await moveUnder(page, await middle(grip(page)), "第二個段落"); }),
    phone("平板橫向：把手停著", async (page) => {
      await finger(page, "touchEnd");
      await page.setViewportSize({ width: 1204, height: 800 });
      await tapForGrip(page, "開頭的短段落");
    }),
    phone("平板橫向：按住浮起", async (page) => { await holdGrip(page); }),
    phone("平板橫向：讓出空位", async (page) => {
      await moveUnder(page, await middle(grip(page)), "最後一段");
    }),
    desktop("桌面：抓起段落再拖回原處，把手不露出來", async (page) => {
      await line(page, "第二個段落").hover();
      const handle = page.locator(".md-paragraph-handle");
      await handle.waitFor();
      const at = await middle(handle);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x, at.y + 80, { steps: 6 });
      await page.mouse.move(at.x, at.y + 1, { steps: 6 });
      await page.waitForTimeout(400);
      const opacity = await handle.evaluate((el) => getComputedStyle(el).opacity);
      if (opacity !== "0") throw new Error(`拖動中把手還看得到（opacity ${opacity}）`);
      await page.mouse.up();
    }),
  ],
};
