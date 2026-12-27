// 網址指到的筆記：在垃圾桶時回到清單、清單上方說「這篇已經刪除」並可復原；找不到時只說它不存在或沒有權限。筆記是編的假資料。
import { IDS } from "../layout-audit/seed.mjs";

const ID = "00000000-0000-4000-8000-0000000f0001";
const at = async (page, id) => {
  const url = new URL(page.url());
  url.searchParams.set("node", id);
  await page.goto(url.href);
};

export default {
  name: "網址指到已刪除的筆記",
  open: `?view=notes&node=${IDS.childB}&lens=editor`,
  steps: [
    ["打開已經刪除的筆記的網址", async (page) => {
      await page.evaluate(async (id) => {
        const send = async (method, path, key, body) => {
          const r = await fetch(path, { method, headers: { "content-type": "application/json", "idempotency-key": key }, body });
          if (r.status >= 300) throw new Error(`${path} ${r.status}`);
        };
        await send("POST", "/api/nodes", "00000000-0000-4000-8000-0000000f0002", JSON.stringify({ id, title: "上週的草稿", markdown: "" }));
        await send("DELETE", `/api/nodes/${id}`, "00000000-0000-4000-8000-0000000f0003");
      }, ID);
      await at(page, ID);
      await page.getByText("這篇已經刪除").filter({ visible: true }).waitFor();
    }],
    ["按「復原」", async (page) => {
      await page.getByRole("status").filter({ visible: true }).getByRole("button", { name: "復原" }).click();
      await page.getByText("上週的草稿").or(page.locator("input[value='上週的草稿']")).filter({ visible: true }).first().waitFor();
    }],
    ["打開不存在的網址", async (page) => {
      await at(page, "00000000-0000-4000-8000-0000000f0099");
      await page.getByText("它已經不存在，或你沒有權限看到。").filter({ visible: true }).waitFor();
    }],
    ["關掉那一行", (page) => page.getByRole("status").filter({ visible: true }).getByRole("button", { name: "關閉" }).click()],
  ],
};
