// 手指（桌面是滑鼠）點手寫頁不冒出鍵盤焦點框；按 Tab 走到的照樣有一圈。
import { IDS, seedInkNote } from "../layout-audit/seed.mjs";

export default {
  name: "點手寫頁的焦點框",
  open: "?view=notes",
  steps: [
    ["打開手寫筆記", async (page) => {
      await seedInkNote(page);
      await page.goto(new URL(`?view=notes&node=${IDS.inkNote}`, page.url()).href);
      await page.getByRole("tab", { name: "手寫" }).click();
      await page.locator(".page-ink-surface").first().waitFor();
    }],
    ["點手寫頁旁邊的空白", async (page, { phone }) => {
      // 剛用過鍵盤時，瀏覽器會把程式拿的焦點當鍵盤的：先按一下 Shift，改前的框一定畫得出來。
      await page.keyboard.press("Shift");
      const box = await page.locator(".ink-note").boundingBox();
      if (phone) await page.touchscreen.tap(box.x + 6, box.y + box.height / 2);
      else await page.mouse.click(box.x + 6, box.y + box.height / 2);
    }],
    ["按 Shift+Tab 再按 Tab：鍵盤走回手寫頁就有框", async (page) => {
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
    }],
  ],
};
