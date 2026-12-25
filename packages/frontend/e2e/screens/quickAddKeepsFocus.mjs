// 檢視底部的快速新增：打標題、按 Enter，不再點一次就接著打下一個標題。
export default {
  name: "快速新增連續打",
  open: "?view=notes",
  steps: [
    ["打開父筆記的表格，按「新增子筆記」", async (page, { ids, base }) => {
      await page.evaluate(async (id) => {
        const r = await fetch(`/api/nodes/${id}/views`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layout: "table", name: "表格" }) });
        if (!r.ok) throw new Error(`views → ${r.status}`);
      }, ids.parent);
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`);
      await page.getByRole("tab", { name: "表格" }).click();
      await page.getByRole("button", { name: "新增子筆記" }).click();
    }],
    ["打第一個標題，按 Enter", async (page) => {
      await page.keyboard.type("第一個新子筆記");
      await page.keyboard.press("Enter");
      await page.getByText("第一個新子筆記").first().waitFor();
      await page.waitForTimeout(1000); // 人打下一個標題之前的停頓
    }],
    ["不點任何地方，接著打第二個", async (page) => {
      await page.keyboard.type("第二個新子筆記");
      await page.keyboard.press("Enter");
    }],
  ],
};
