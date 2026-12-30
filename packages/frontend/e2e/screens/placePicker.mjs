// 選位置的畫面（PlacePicker）：建立面板的「放在」、側欄筆記選單的「移動到…」、標題上方路徑列的「移到…」，
// 和日記設定的「選一則筆記…」。手機 390 是底部面板，桌面是彈出或置中的卡片。
import { listMore, openSettings } from "../browser-app/helpers/phoneShell.mjs";
import { IDS } from "../layout-audit/seed.mjs";

const openNoteList = async (page, phone) => { if (phone) await page.getByRole("button", { name: "筆記列表" }).click(); };
const closeTop = async (page) => { await page.keyboard.press("Escape"); };

export default {
  name: "選位置",
  open: `?view=notes&node=${IDS.childB}&lens=editor`,
  steps: [
    ["打開筆記的選單", async (page, { phone }) => {
      await openNoteList(page, phone);
      await page.getByRole("button", { name: /^子筆記乙/ }).first().click({ button: "right" });
    }],
    ["移動到…（目前位置那一支是打開的）", (page) => page.getByRole("menuitem", { name: "移動到…" }).click()],
    ["搜尋打「子甲」（字照順序、跳著打）", (page) => page.keyboard.type("子甲")],
    ["關掉", closeTop],
    ["路徑列的「移到…」", async (page, { phone }) => {
      if (phone) {
        await page.getByText("子筆記乙").first().click();
        await page.getByRole("button", { name: /^此筆記的位置/ }).click();
        await page.getByRole("menuitem", { name: "移動到別處…" }).click();
      } else {
        await page.locator(".note-topbar").hover();
        await page.getByRole("button", { name: "移到…", exact: true }).click();
      }
    }],
    ["關掉路徑列的清單", closeTop],
    ["打開建立面板", async (page, { phone }) => {
      await openNoteList(page, phone);
      if (phone) {
        await listMore(page).click();
        await page.getByRole("menuitem", { name: "建立", exact: true }).click();
      } else await page.getByRole("button", { name: "建立", exact: true }).click();
    }],
    ["建立面板的「放在」", (page) => page.getByRole("button", { name: /^放在/ }).click()],
    ["回到建立面板", (page) => page.getByRole("button", { name: "返回", exact: true }).click()],
    ["關掉建立面板，打開設定", async (page, { phone }) => {
      await closeTop(page);
      if (phone) {
        await openSettings(page);
      } else await page.locator(".app-topbar .topbar-settings").click();
    }],
    ["設定的「功能」→ 日記", async (page) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /^功能/ }).first().click();
      await dialog.getByRole("button", { name: /日記|每日筆記/ }).first().click();
    }],
    ["選一則筆記…", (page) => page.getByRole("button", { name: "選一則筆記…" }).click()],
  ],
};
