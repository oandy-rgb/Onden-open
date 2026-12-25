// 筆記預覽的左緣：三位數以上的清單序號，和行首連結的鍵盤焦點框，改前被裁掉。淺色與深色。
const MARKDOWN = [
  "一般段落，文字起點在這裡。",
  "[行首的連結](https://example.com/) 開頭的段落。",
  "- [清單裡行首的連結](https://example.com/) 開頭的項目",
  "998. 第一項\n999. 第二項\n1000. 第三項",
].join("\n\n");

/** 按一下鍵再給焦點，瀏覽器才畫鍵盤焦點框。 */
async function focusLink(page, name) {
  await page.keyboard.press("Shift");
  await page.locator(".note-document .obsidian-preview").getByRole("link", { name, exact: true }).focus();
}

export default {
  name: "筆記預覽左緣",
  open: "?view=notes",
  steps: [
    ["打開有長序號清單的筆記", async (page, { base }) => {
      const id = await page.evaluate(async (markdown) => {
        const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "預覽左緣", markdown }) });
        return (await r.json()).id;
      }, MARKDOWN);
      for (let i = 0; i < 60; i++) {
        const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
        if (!state.unsaved && state.lastSavedAt !== null) break;
        await page.waitForTimeout(400);
      }
      await page.goto(`${base}?view=notes&node=${id}`);
      await page.locator(".note-document .cm-content").waitFor({ timeout: 60_000 });
    }],
    ["切到預覽", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();
        await page.getByRole("menuitem", { name: "預覽", exact: true }).click();
      } else {
        await page.getByRole("radio", { name: "預覽", exact: true }).filter({ visible: true }).first().click();
      }
      await page.locator(".note-document .obsidian-preview ol").waitFor();
    }],
    ["鍵盤焦點在行首連結", (page) => focusLink(page, "行首的連結")],
    ["鍵盤焦點在清單裡的行首連結", (page) => focusLink(page, "清單裡行首的連結")],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色：鍵盤焦點回到行首連結", (page) => focusLink(page, "行首的連結")],
  ],
};
