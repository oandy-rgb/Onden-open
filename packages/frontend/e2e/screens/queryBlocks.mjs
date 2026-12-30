// 筆記裡的兩種查詢區塊：列出符合的筆記，被列到的筆記改名後區塊自己跟著更新。
import { IDS } from "../layout-audit/seed.mjs";
import { noteMore } from "../browser-app/helpers/phoneShell.mjs";

const NOTE = "00000000-0000-4000-8000-000000000901";
const BODY = [
  "```onden-query", "tags: 版面測試", "sort: title", "```", "",
  "```onden-base", "filters:", "  and:", "    - file.hasTag(\"專案\")", "views:", "  - type: table", "    order: [file.name]", "```", "",
].join("\n");

const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });

export default {
  name: "筆記裡的查詢區塊",
  open: `?view=notes&node=${IDS.long}&lens=editor`,
  steps: [
    ["打開放了兩個查詢區塊的筆記", async (page, { phone }) => {
      await send(page, "POST", "/api/nodes", { id: NOTE, title: "查詢區塊", markdown: BODY });
      await page.goto(new URL(`?view=notes&node=${NOTE}&lens=editor`, page.url()).href);
      // 手機的預覽在「⋯」面板裡；桌面是標題列的切換。
      if (phone) {
        await noteMore(page).click();
        await page.getByRole("menuitem", { name: "預覽" }).click();
      } else {
        await page.getByRole("radio", { name: /預覽|閱讀/ }).first().click();
      }
      await page.locator(".onden-query-results li").first().waitFor();
      await page.locator(".bases-table tbody tr").first().waitFor();
    }],
    ["被列到的筆記改名，兩個區塊自己更新", async (page) => {
      await send(page, "PATCH", `/api/nodes/${IDS.long}`, { title: "改過名字的長筆記" });
      await page.locator(".onden-query-results").getByText("改過名字的長筆記").waitFor();
      await page.locator(".bases-table").getByText("改過名字的長筆記").waitFor();
    }],
  ],
};
