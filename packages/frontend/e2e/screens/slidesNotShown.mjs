// 簡報放不下的那一頁要說出來：太長的程式碼（開頭不能被切掉）、版型沒放上的條列、匯出時的頁碼。
const code = Array.from({ length: 24 }, (_, i) => `const line${i + 1} = ${i};`).join("\n");
const note = `## 太長的程式\n\n\`\`\`js\n${code}\n\`\`\`\n\n## 重點\n\n- 第一點\n- 第二點\n- 第三點\n- 第四點\n- 第五點\n`;

export default {
  name: "簡報放不下時的說明",
  open: "?view=notes",
  steps: [
    ["放一則兩頁的筆記", (page) => page.evaluate(async (markdown) => {
      const made = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "放不下的簡報", markdown }) });
      if (!made.ok) throw new Error(`加筆記失敗 ${made.status}`);
    }, note), { still: "只放資料，畫面不一定馬上變" }],
    ["打開筆記，加上簡報分頁", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "返回筆記列表" }).click();
      await page.getByText("放不下的簡報", { exact: true }).first().click();
      await page.getByRole("button", { name: "新增檢視" }).filter({ visible: true }).first().click();
      await page.locator("[role=menu],[role=dialog],[role=listbox]").getByText("簡報", { exact: true }).first().click();
      await page.locator(".sp-big .sv-canvas").waitFor();
      await page.locator(".sp-hint").waitFor();
    }],
    ["第二頁改用「三個重點」，看哪兩點沒放上", async (page) => {
      await page.locator('.sp-thumbs li[data-reorder-index="1"] .sp-hit').click();
      await page.getByRole("button", { name: /^版型：/ }).click();
      await page.getByRole("radio", { name: "三個重點" }).click();
      await page.getByRole("button", { name: "套用" }).click();
    }],
    ["匯出 PPTX，看哪幾頁要注意", async (page) => {
      await page.getByRole("button", { name: "匯出 PPTX" }).click();
      await page.getByRole("button", { name: "匯出", exact: true }).click();
      await page.getByText("已匯出。").waitFor();
    }],
  ],
};
