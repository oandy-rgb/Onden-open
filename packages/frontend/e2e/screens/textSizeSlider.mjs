// 設定 › 書寫的「文字大小」：拉到最大、最小，預覽跟著變，圓點停在軌道的兩端；回到筆記，字也是那個大小。
import settingsWriting from "./settingsWriting.mjs";

const slider = (page) => page.getByRole("slider", { name: "文字大小" });

export default {
  name: "文字大小的滑桿",
  open: settingsWriting.open,
  steps: [
    settingsWriting.steps[0],
    ["拉到最大", async (page) => { await slider(page).fill("4"); }],
    ["拉到最小", async (page) => { await slider(page).fill("0"); }],
    ["最大，回到筆記", async (page) => {
      await slider(page).fill("4");
      await page.getByRole("button", { name: "關閉" }).first().click();
    }],
  ],
};
