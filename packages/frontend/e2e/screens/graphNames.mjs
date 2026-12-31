// 關係圖：名字畫在圓點和線的上面。多放一群互相靠近的筆記，讓點和名字擠在一起。
const settle = (page) => page.waitForTimeout(9000); // 版面最多跑 8 秒就停
// 整體圖手機和電腦同一個元件（SVG）；「完整關係」是畫布。
const whole = (page) => page.locator(".workspace-graph-canvas svg").waitFor();

export default {
  name: "關係圖的名字",
  open: "?view=notes",
  steps: [
    ["打開關係圖", async (page, { base }) => {
      await page.evaluate(async () => {
        const post = async (path, body) => {
          const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          if (!r.ok) throw new Error(`POST ${path} → ${r.status}`);
          return r.json();
        };
        const hub = await post("/api/nodes", { title: "資料結構總整理", node_type: "content" });
        for (let i = 1; i <= 14; i++) {
          await post("/api/nodes", { title: `第 ${i} 週的課堂筆記`, node_type: "content", markdown: `[[${hub.title}]]` });
        }
      });
      await page.goto(`${base}?view=graph`);
      await whole(page);
      await settle(page);
    }],
    ["換成深色", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(1000);
    }],
    ["以一則筆記為中心（資訊欄的「完整關係」）", async (page, { base, ids }) => {
      await page.goto(`${base}?view=graph&focus=${ids.parent}`);
      await page.locator(".all-cards-graph-wrap canvas").waitFor();
      await settle(page);
    }],
  ],
};
