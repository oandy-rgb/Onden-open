// 選給 AI 看的筆記：手機在提問框打 `@` 打開「放在…」那種底部面板（搜尋、展開、選一則、返回）；桌面打 `@` 是提問框旁的小清單。
// 打開 AI 面板的三步和假的回答者沿用 aiPanel.mjs。
import { panelScript } from "./aiPanel.mjs";

const box = (page) => page.getByRole("textbox", { name: "問 AI", exact: true });
const sheet = (page) => page.getByRole("dialog", { name: "給 AI 看的筆記和標籤" });
const ask = async (page, text) => { await box(page).click(); await page.keyboard.press("End"); await page.keyboard.type(text); };

export default {
  ...panelScript("這是先前的回答。"),
  name: "AI 選筆記",
  steps: [
    ...panelScript("這是先前的回答。").steps,
    ["在提問框打 @", (page) => ask(page, "看看 @")],
    ["搜尋「子」", async (page, { phone }) => {
      if (phone) await sheet(page).getByRole("combobox").fill("子");
      else await page.keyboard.type("子");
    }],
    ["手機展開父筆記／桌面按 ↓", async (page, { phone }) => {
      if (!phone) return page.keyboard.press("ArrowDown");
      await sheet(page).getByRole("combobox").fill("");
      await sheet(page).getByRole("button", { name: "展開「有子筆記的父筆記」底下" }).click();
    }],
    ["選一則", async (page, { phone }) => {
      if (phone) await sheet(page).getByRole("treeitem", { name: "子筆記丙" }).click();
      else await page.keyboard.press("Enter");
    }],
    ["再打一次 @", (page) => ask(page, " @")],
    ["手機按取消（文字不變）／桌面刪掉 @", async (page, { phone }) => {
      if (phone) return sheet(page).getByRole("button", { name: "取消" }).click();
      await page.keyboard.press("Backspace");
    }],
  ],
};
