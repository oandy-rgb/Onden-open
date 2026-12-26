// 用滑鼠在嵌入的小節上拖曳：字被選起來（可以複製），不會打開「修改來源」。手機寬沒有滑鼠，只看點一下照舊。
const make = (page, title, markdown) => page.evaluate(async (body) => {
  const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`POST /api/nodes → ${r.status}`);
  return (await r.json()).id;
}, { title, markdown });

export default {
  name: "在嵌入的小節裡選字",
  open: "?view=notes",
  steps: [
    ["打開嵌入別篇小節的筆記", async (page, { base }) => {
      await make(page, "嵌入來源", "## 本週目標\n\n讀完第一章，做完後面的習題。\n\n## 下一節\n\n不嵌入。");
      const host = await make(page, "嵌入的筆記", "![[嵌入來源#本週目標]]\n\n結尾。");
      await page.goto(`${base}?view=notes&node=${host}`);
      await page.locator(".cm-embed .md-transclusion-body p").waitFor();
    }],
    ["用滑鼠拖過嵌入裡的字（手機寬：點一下，照舊打開修改來源）", async (page, { phone }) => {
      if (phone) return page.locator(".cm-embed .md-transclusion-body p").tap();
      const box = await page.locator(".cm-embed .md-transclusion-body p").boundingBox();
      await page.mouse.move(box.x + 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
    }],
  ],
};
