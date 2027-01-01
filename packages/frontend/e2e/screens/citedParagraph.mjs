// 別則筆記用 `[[筆記/段落開頭]]` 連到一段時，那一段右邊要有「被引用」的數字；點開是清單，刪掉那一段會提醒。
// 改前：新寫法的連結不算，段落旁邊什麼都沒有。

const TARGET = "蘋果種植筆記\n\n秋天採收以前先疏果，留下的果子才會大。\n\n結尾。";

async function saved(page) {
  for (let i = 0; i < 60; i++) {
    const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
    if (!state.unsaved && state.lastSavedAt !== null) return;
    await page.waitForTimeout(400);
  }
}

export default {
  name: "段落被引用的數字",
  open: "?view=notes",
  steps: [
    ["打開被別則連到的筆記", async (page, { base }) => {
      const id = await page.evaluate(async (markdown) => {
        const send = async (method, url, data) => {
          const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
          if (!r.ok) throw new Error(`${method} ${url} ${r.status}`);
          return r.json();
        };
        const target = await send("POST", "/api/nodes", { title: "果園", markdown });
        const source = await send("POST", "/api/nodes", { title: "週末待辦", markdown: "先看一下" });
        const words = "秋天採收以前先疏果";
        const made = await send("POST", `/api/nodes/${target.id}/block-links`, { source_note_id: source.id, at: markdown.indexOf(words), seen_text: words });
        await send("PATCH", `/api/nodes/${source.id}`, { markdown: `先看一下 [[${made.link}]]` });
        return target.id;
      }, TARGET);
      await saved(page);
      await page.goto(`${base}?view=notes&node=${id}`);
      await page.getByText("結尾。").waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2500);
    }],
    ["點段落右邊的數字", async (page) => {
      await page.locator(".cm-block-cited, [data-cited]").first().click({ position: { x: 4, y: 4 } });
      await page.getByRole("menu").waitFor();
    }],
    ["刪掉那一段", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByText("秋天採收以前先疏果").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Shift+Home");
      await page.keyboard.press("Backspace");
      await page.getByText("這段有 1 處引用").waitFor();
    }],
  ],
};
