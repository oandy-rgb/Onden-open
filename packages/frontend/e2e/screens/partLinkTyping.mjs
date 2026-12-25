// 點 [[筆記/段落]] 過去之後，回到第一行打 qwer：四個字都在第一行，游標不被拉回那一段。
const TARGET = ["第一行", ...Array.from({ length: 30 }, (_, i) => `撐高頁面的第 ${i + 1} 段。`), "目標段的開頭在這裡。"].join("\n\n");

const make = (page, title, markdown) => page.evaluate(async (body) => {
  const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`POST /api/nodes → ${r.status}`);
  return (await r.json()).id;
}, { title, markdown });

export default {
  name: "點段落連結後打字",
  open: "?view=notes",
  steps: [
    ["打開寫著段落連結的筆記", async (page, { base }) => {
      await make(page, "目標筆記", TARGET);
      const source = await make(page, "來源筆記", "[[目標筆記/目標段的開頭]]");
      await page.goto(`${base}?view=notes&node=${source}`);
      await page.locator(".md-editor-cm .cm-content", { hasText: "目標筆記 ›" }).waitFor();
    }],
    ["切到預覽", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: /更多/ }).first().click();
      await page.getByRole(phone ? "menuitem" : "radio", { name: "預覽" }).click();
      await page.getByRole("button", { name: /目標筆記 › 目標段/ }).waitFor();
    }],
    ["點連結，到目標筆記", async (page) => {
      await page.getByRole("button", { name: /目標筆記 › 目標段/ }).click();
      await page.getByText("撐高頁面的第 1 段。").waitFor();
    }],
    ["回到編輯，停在目標段", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: /更多/ }).first().click();
      await page.getByRole(phone ? "menuitem" : "radio", { name: "編輯" }).click();
      await page.locator(".md-editor-cm .cm-line", { hasText: "目標段的開頭" }).waitFor();
    }],
    ["捲回頂端，點第一行開頭", async (page, { phone }) => {
      // Only the lines on screen are drawn, so the first line has to be scrolled to.
      await page.mouse.move(phone ? 195 : 700, 400);
      await page.mouse.wheel(0, -100_000);
      await page.locator(".md-editor-cm .cm-line", { hasText: /^第一行$/ }).click();
      await page.keyboard.press("Home");
    }],
    ["打 qwer", async (page) => {
      await page.keyboard.type("qwer", { delay: 120 });
    }],
  ],
};
