// 「有關」：電腦在右側面板；手機按上方的「資訊」，從底部拉出面板。改版前同一支腳本拍到的是舊的分頁、筆記下方的反向連結和整頁的資訊畫面。
import { IDS } from "../layout-audit/seed.mjs";
import { fakeAnswerer } from "./aiPanel.mjs";

const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RICH = id(801), EMPTY = id(802);
const KEYBOARD = 300;

/** 換頁後「上次的修改已經存好了」的提示會蓋在面板上：等它自己消失。 */
async function noSavedNotice(page) {
  const notice = page.locator(".toast").filter({ hasText: "已經存好了" });
  await notice.first().waitFor({ timeout: 3_000 }).catch(() => {});
  for (const toast of await notice.all()) await toast.getByRole("button").last().click();
}

/** 手機的內容在底部面板，按上方的「資訊」打開；電腦在右側面板。 */
async function reveal(page, phone) {
  await noSavedNotice(page);
  if (phone && !(await page.locator(".note-info-sheet").count())) await page.getByRole("button", { name: "資訊", exact: true }).filter({ visible: true }).first().click();
}

async function openNote(page, base, phone, node, text) {
  await page.goto(`${base}?view=notes&node=${node}&lens=editor`);
  await page.getByText(text).first().waitFor();
  await reveal(page, phone);
}

export default {
  name: "有關",
  open: "?view=notes",
  steps: [
    ["內容多的筆記（手機：半高）", async (page, { base, phone }) => {
      await send(page, "POST", "/api/nodes", { id: RICH, title: "二分搜尋", markdown: "每次砍掉一半。\n\n- [ ] 複習邊界條件 {task}\n\n見 [[有子筆記的父筆記]]。" });
      for (const [n, title, markdown] of [
        [811, "演算法第九週", "老師說考試一定考 [[二分搜尋]]，特別是找第一個大於等於的位置。"],
        [812, "資料結構整理", "有序陣列的查詢用 [[二分搜尋]]，雜湊表不需要排序。"],
        [813, "考前清單", "[[二分搜尋]] 的迴圈不變量要能自己寫出來。"],
        [814, "讀書會紀錄", "有人問二分搜尋能不能用在鏈結串列。"],
      ]) await send(page, "POST", "/api/nodes", { id: id(n), title, markdown });
      await openNote(page, base, phone, RICH, "每次砍掉一半");
      await page.getByText("一定考").first().waitFor();
    }],
    ["拖高", async (page, { phone }) => {
      // 電腦沒有面板高度：停在同一個畫面。
      if (phone) await page.getByRole("button", { name: "全螢幕" }).click();
    }, { still: "電腦的右側面板沒有高度可拉" }],
    ["按 ＋", async (page, { phone }) => {
      const add = page.getByRole("button", { name: "對這則做的事" }).filter({ visible: true });
      // 改版前沒有 ＋：拍「功能」分頁。
      if (await add.count()) await add.first().click();
      else if (!phone) await page.getByRole("tab", { name: "功能" }).click();
      else await page.getByRole("tab", { name: "功能" }).filter({ visible: true }).click();
    }, { still: "改版前手機的資訊畫面本來就停在「功能」分頁" }],
    ["沒有東西", async (page, { base, phone }) => {
      await send(page, "POST", "/api/nodes", { id: EMPTY, title: "空白的一天", markdown: "只有一句話。" });
      await openNote(page, base, phone, EMPTY, "只有一句話");
    }],
    ["沒有東西（深色）", async (page) => { await page.emulateMedia({ colorScheme: "dark" }); }],
    ["內容多（深色，半高）", async (page, { base, phone }) => {
      await openNote(page, base, phone, RICH, "每次砍掉一半");
      await page.getByText("一定考").first().waitFor();
    }],
    ["拖高（深色）", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "全螢幕" }).click();
    }, { still: "電腦的右側面板沒有高度可拉" }],
    ["並排時", async (page, { base, phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      // 手機沒有並排：看有子筆記的那一則，面板關著，筆記下面只有子筆記清單。
      await page.goto(phone ? `${base}?view=notes&node=${IDS.parent}&lens=editor` : `${base}?view=notes&node=${RICH}&lens=editor&right=note:${IDS.long}:content`);
      await page.getByText(phone ? "父筆記的內文" : "每次砍掉一半").first().waitFor();
      await noSavedNotice(page);
    }],
    ["打開 AI 功能", async (page, { base, phone }) => {
      // 「有關」旁邊多一個「AI」分頁。
      await send(page, "PATCH", "/api/workspace/modules", { module: "ai", imported: true });
      await fakeAnswerer(page); // 有一個可用的 AI，分頁裡才有輸入框。
      await openNote(page, base, phone, RICH, "每次砍掉一半");
      await page.locator("#info-tab-ai").waitFor();
    }],
    ["AI 分頁開著鍵盤", async (page, { phone }) => {
      await page.locator("#info-tab-ai").click();
      const input = page.locator(".info-panel .note-ai-input").first();
      await input.waitFor();
      if (!phone) return;
      // 鍵盤是假的：把 visualViewport 的高度縮 300px，再蓋一塊灰色代表鍵盤。模擬，不是實機。
      await input.click();
      await page.evaluate((keyboard) => {
        const full = window.innerHeight;
        Object.defineProperty(window.visualViewport, "height", { get: () => full - keyboard, configurable: true });
        window.visualViewport.dispatchEvent(new Event("resize"));
        const cover = document.body.appendChild(document.createElement("div"));
        cover.textContent = "（模擬的鍵盤）";
        cover.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${keyboard}px;background:#bbb;z-index:9999;text-align:center;pointer-events:none`;
      }, KEYBOARD);
      await page.waitForTimeout(1500);
      await page.keyboard.type("這篇在講什麼？");
    }],
  ],
};
