// 標題下的欄位格：一則有標籤欄位、一則只有自己的屬性，看欄位離上面那行字和下面內文的距離，以及按下去能改。
const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });

export default {
  name: "標題下的欄位格",
  open: "?view=notes",
  steps: [
    ["打開有欄位的筆記", async (page, { ids, base }) => {
      await send(page, "PATCH", `/api/tags/${ids.projectTag}/schema`, { fields: [{ name: "score", label: "評分", type: "number" }] });
      await send(page, "PUT", `/api/nodes/${ids.parent}/attributes/score`, { value: "7", value_type: "number" });
      await send(page, "PUT", `/api/nodes/${ids.childA}/attributes/來源`, { value: "圖書館", value_type: "text" });
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`);
      await page.locator(".ff-cell", { hasText: "評分" }).waitFor();
    }],
    ["按評分，打開輸入框", async (page) => {
      await page.locator(".ff-cell", { hasText: "評分" }).click();
      await page.locator(".ff-cell--editing input").waitFor();
    }],
    ["按十顆星、名稱很長的評分", async (page, { ids, base }) => {
      await send(page, "PATCH", `/api/tags/${ids.projectTag}/schema`, { fields: [{ name: "stars", label: "這是一個名稱特別特別長所以會折行的評分欄位名稱", type: "rating", max: 10 }] });
      await send(page, "PUT", `/api/nodes/${ids.parent}/attributes/stars`, { value: "7", value_type: "number" });
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`);
      await page.locator(".ff-cell", { hasText: "這是一個名稱特別" }).click();
      await page.locator(".ff-cell--editing .star-rating").waitFor();
    }],
    ["打開標籤卡片", async (page) => {
      await page.locator(".note-meta-line .prop-tag-name").first().click();
      await page.locator(".note-meta-cards").waitFor();
    }],
    ["打開只有自己屬性的筆記", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".inline-prop", { hasText: "圖書館" }).waitFor();
    }],
  ],
};
