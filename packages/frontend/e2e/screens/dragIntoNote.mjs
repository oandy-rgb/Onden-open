// 側欄把一則筆記拖到另一則上：放手就搬過去、不問，提示帶「復原」，按了回到原處。
// 手機是按住浮起再拖（手指用派發的觸控事件，不是實機）。

const row = (page, title) => page.locator("[data-sb-id]").filter({ hasText: title }).last();
const head = (page, title) => row(page, title).locator(".obsidian-group-header, .obsidian-page-button").first();
const middle = async (locator) => {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const NOTE = "快速上手";
const INTO = "讀書筆記：作業系統";

export default {
  name: "拖進另一則筆記",
  open: "?view=notes",
  steps: [
    ["按住拖到另一則上", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await head(page, NOTE).waitFor();
      const to = await middle(head(page, INTO));
      const from = await middle(head(page, NOTE));
      if (!phone) {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        return;
      }
      const cdp = await page.context().newCDPSession(page);
      page.dragFinger = (type, at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ ...at, id: 1 }] : [] });
      await page.dragFinger("touchStart", from);
      await page.waitForTimeout(450);
      for (let i = 1; i <= 6; i++) await page.dragFinger("touchMove", { x: from.x, y: from.y + ((to.y - from.y) * i) / 6 });
    }],
    ["放手：直接搬過去", async (page, { phone }) => {
      if (phone) await page.dragFinger("touchEnd"); else await page.mouse.up();
      await page.waitForTimeout(800);
    }],
    ["按復原", async (page) => {
      const undo = page.getByRole("button", { name: "復原", exact: true });
      if (await undo.count()) await undo.first().click(); else await page.keyboard.press("Escape");
      await page.waitForTimeout(800);
    }],
  ],
};
