// 從樹上隱藏一個資料夾：右鍵（手機長按出的同一份選單）→ 從空間頁找得到 → 搜尋標「已隱藏」→ 放回樹上。
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

const PARENT = /^有子筆記的父筆記/;

export default {
  name: "從樹上隱藏",
  open: "?view=notes",
  steps: [
    ["打開資料夾的選單", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByRole("button", { name: PARENT }).first().click({ button: "right" });
    }],
    ["從樹上隱藏：說收到哪裡，有復原", async (page) => {
      await page.getByRole("menuitem", { name: "從樹上隱藏" }).click();
      await page.getByRole("button", { name: "復原" }).waitFor();
    }],
    ["按空間名：最下面有「隱藏的筆記」", async (page) => {
      await page.locator(".sb-space-heading__open").first().click();
      await page.getByRole("button", { name: /隱藏的筆記/ }).waitFor();
    }],
    ["打開隱藏的筆記", (page) => page.getByRole("button", { name: /隱藏的筆記/ }).click()],
    ["打開那則筆記", (page) => page.locator(".space-page-row .space-page-open").first().click()],
    ["它的 ⋯ 可以放回樹上", async (page) => {
      await page.locator(".note-actions-overflow > .note-actions-more-btn").first().click();
      await page.getByRole("menuitem", { name: "放回樹上" }).waitFor();
    }],
    ["搜尋它：標「已隱藏」", async (page, { base, phone }) => {
      await page.goto(`${base}?view=notes`);
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "搜尋筆記");
      } else await page.getByRole("button", { name: "搜尋筆記" }).click();
      await page.keyboard.type("有子筆記的父筆記");
      await page.getByText("已隱藏").first().waitFor();
    }],
  ],
};
