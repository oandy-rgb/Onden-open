// 在任務那一行後面接著打字、下面再寫一行說明：預覽裡它還是任務。
const made = (page) => page.evaluate(async () => {
  const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "任務行", markdown: "- [ ] 交作業 {task}" }) });
  if (!r.ok) throw new Error(`POST /api/nodes → ${r.status}`);
  return (await r.json()).id;
});

export default {
  name: "任務行後面寫字",
  open: "?view=notes",
  steps: [
    ["打開只有一行任務的筆記", async (page, { base }) => {
      await page.goto(`${base}?view=notes&node=${await made(page)}`);
      await page.locator(".md-editor-cm .cm-line", { hasText: "交作業" }).waitFor();
    }],
    ["在行尾接著打字", async (page) => {
      await page.locator(".md-editor-cm .cm-line", { hasText: "交作業" }).click();
      await page.keyboard.press("End");
      await page.keyboard.type("明天交", { delay: 60 });
    }],
    ["換到下面寫一行說明", async (page) => {
      // A new item, then its bullet taken back: the line under the task.
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      for (let i = 0; i < 2; i++) await page.keyboard.press("Backspace");
      await page.keyboard.type("記得附上封面", { delay: 60 });
    }],
  ],
};
