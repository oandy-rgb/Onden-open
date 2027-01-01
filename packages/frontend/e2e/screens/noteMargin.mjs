// 「有關」：電腦在右側面板；手機按上方的「資訊」，從右邊打開一欄。改版前同一支腳本拍到的是從底部拉出的面板。
import { IDS } from "../layout-audit/seed.mjs";
import { fakeAnswerer } from "./aiPanel.mjs";

const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RICH = id(801), EMPTY = id(802), PARENT = id(820), CARD = id(821);

/** 換頁後「上次的修改已經存好了」的提示會蓋在面板上：等它自己消失。 */
async function noSavedNotice(page) {
  const notice = page.locator(".toast").filter({ hasText: "已經存好了" });
  await notice.first().waitFor({ timeout: 3_000 }).catch(() => {});
  for (const toast of await notice.all()) await toast.getByRole("button").last().click();
}

/** 手機的內容在右邊那一欄（改版前是底部面板），按上方的「資訊」打開；電腦在右側面板。 */
async function reveal(page, phone) {
  await noSavedNotice(page);
  if (phone && !(await page.getByLabel("資訊", { exact: true }).locator(".note-margin").count())) await page.getByRole("button", { name: "資訊", exact: true }).filter({ visible: true }).first().click();
}

/** 筆記的 ⋯。改版前「能對這則做的事」在「有關」的 ＋ 裡：那時這一步拍的是沒有那幾列的 ⋯。 */
const more = (page) => page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();

async function openNote(page, base, phone, node, text) {
  await page.goto(`${base}?view=notes&node=${node}&lens=editor`);
  await page.getByText(text).filter({ visible: true }).first().waitFor();
  await reveal(page, phone);
}

export default {
  name: "有關",
  open: "?view=notes",
  steps: [
    ["內容多的筆記", async (page, { base, phone }) => {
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
    ["按 ⋯：能對這則做的事", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "關閉", exact: true }).filter({ visible: true }).first().click({ timeout: 2_000 }).catch(() => {});
      await more(page);
      await page.getByText("新增任務").first().waitFor({ timeout: 3_000 }).catch(() => {});
    }],
    ["沒有東西", async (page, { base, phone }) => {
      await send(page, "POST", "/api/nodes", { id: EMPTY, title: "空白的一天", markdown: "只有一句話。" });
      await openNote(page, base, phone, EMPTY, "只有一句話");
    }],
    ["沒有東西（深色）", async (page) => { await page.emulateMedia({ colorScheme: "dark" }); }],
    ["內容多（深色）", async (page, { base, phone }) => {
      await openNote(page, base, phone, RICH, "每次砍掉一半");
      await page.getByText("一定考").first().waitFor();
    }],
    ["像真的筆記：上一層有白板、有一條沒有文字的連結", async (page, { base, phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await send(page, "POST", "/api/nodes", { id: PARENT, title: "強化學習", markdown: "這一章的筆記。" });
      await send(page, "POST", "/api/nodes", { id: CARD, title: "policy-based", parent_id: PARENT, markdown: "- policy-based 用梯度上升還是梯度下降？ {review}\n  - 梯度上升，因為目標是提高總成績" });
      await send(page, "PATCH", `/api/boards/${PARENT}`, { cards: { upsert: [{ nodeId: CARD, x: 0, y: 0 }] } });
      await send(page, "POST", "/api/nodes", { id: id(822), title: "Actor-Critic", markdown: "" });
      await send(page, "POST", "/api/edges", { source_node_id: id(822), target_node_id: CARD, edge_type: "knowledge_link" });
      await openNote(page, base, phone, CARD, "梯度上升還是");
      await page.getByText("強化學習").last().waitFor();
      await page.getByText("Actor-Critic").last().waitFor();
    }],
    ["同一則，按 ⋯", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "關閉", exact: true }).filter({ visible: true }).first().click({ timeout: 2_000 }).catch(() => {});
      await more(page);
      await page.getByText("新增任務").first().waitFor({ timeout: 3_000 }).catch(() => {});
    }],
    ["有標籤", async (page, { base, phone }) => {
      await openNote(page, base, phone, IDS.long, "第一節");
      await page.getByRole("region", { name: "#專案" }).filter({ visible: true }).first().waitFor();
    }],
    ["並排時", async (page, { base, phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      // 手機沒有並排：看有子筆記的那一則，面板關著，筆記下面只有子筆記清單。
      await page.goto(phone ? `${base}?view=notes&node=${IDS.parent}&lens=editor` : `${base}?view=notes&node=${RICH}&lens=editor&right=note:${IDS.long}:content`);
      await page.getByText(phone ? "父筆記的內文" : "每次砍掉一半").first().waitFor();
      await noSavedNotice(page);
    }],
    ["打開 AI 功能", async (page, { base, phone }) => {
      // 電腦：「有關」旁邊多一個「AI」分頁。手機：AI 只在上排的 ✨，這一欄還是只有「有關」。
      await send(page, "PATCH", "/api/workspace/modules", { module: "ai", imported: true });
      await fakeAnswerer(page); // 有一個可用的 AI，分頁裡才有輸入框。
      await openNote(page, base, phone, RICH, "每次砍掉一半");
      if (!phone) await page.locator("#info-tab-ai").waitFor();
      await page.getByText("一定考").first().waitFor();
    }],
    ["電腦的 AI 分頁", async (page, { phone }) => {
      if (phone) return;
      await page.locator("#info-tab-ai").click();
      await page.locator(".info-panel .note-ai-input").first().waitFor();
    }, { still: "手機沒有這個分頁" }],
  ],
};
