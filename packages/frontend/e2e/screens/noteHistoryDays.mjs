// 單篇歷史：上方「有改過的日子」，點一天看那天結束時的樣子，要看那天裡的每一步才展開滑桿。瀏覽器版做不出跨天的歷史，
// 所以版本清單是固定的假資料（照頁面的時鐘往前推幾天）；畫面與資料層是真的。
const fake = (page, id) => page.evaluate((id) => {
  const real = window.fetch.bind(window);
  const at = (daysAgo, hour) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
  const version = (n, daysAgo, hour, markdown) => ({ id: `v${n}`, title: "讀書計畫", markdown, changed_at: at(daysAgo, hour), actor_name: null, actor_type: "user" });
  const versions = [
    version(4, 2, 15, "## 讀書計畫\n\n週一讀第一章。\n\n週三做習題 1 到 10。\n\n週五整理筆記。"),
    version(3, 2, 10, "## 讀書計畫\n\n週一讀第一章。\n\n週三做習題 1 到 10。"),
    version(2, 5, 11, "## 讀書計畫\n\n週一讀第一章。\n\n週三做習題。"),
    version(1, 12, 9, "## 讀書計畫\n\n週一讀第一章。"),
  ];
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === `/api/nodes/${id}/versions`) return new Response(JSON.stringify(versions), { status: 200, headers: { "content-type": "application/json" } });
    return real(input, init);
  };
}, id);

// 打開筆記前就裝好：版本清單和筆記一起載到，有 26 個日子。
const fakeMany = (id) => {
  const real = window.fetch.bind(window);
  const versions = Array.from({ length: 26 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - 1 - i * 8); d.setHours(10, 0, 0, 0);
    return { id: `m${26 - i}`, title: "讀書計畫", markdown: `第 ${26 - i} 次。`, changed_at: d.toISOString(), actor_name: null, actor_type: "user" };
  });
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === `/api/nodes/${id}/versions`) return new Response(JSON.stringify(versions), { status: 200, headers: { "content-type": "application/json" } });
    return real(input, init);
  };
};

export default {
  name: "筆記歷史的日子",
  open: "?view=notes",
  steps: [
    ["打開筆記的歷史", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".note-history-link").first().waitFor();
      await fake(page, ids.childA);
      await page.locator(".note-history-link").first().click();
      await page.locator(".nh-paper").getByText("週一讀第一章。").waitFor();
    }],
    ["點較早的一天", async (page) => {
      await page.locator(".nh-day").nth(1).click();
    }],
    ["點有兩次修改的那一天，展開那天的細節", async (page) => {
      await page.locator(".nh-day").nth(2).click();
      await page.locator(".nh-steps-toggle").click();
      await page.getByRole("slider").waitFor();
    }],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    // 清單在打開歷史之前就載好、日子多到要捲：打開後選中的那天要在那一排看得到的範圍裡。
    ["改過很多天的筆記，打開就看得到選中的那一天", async (page, { ids, base }) => {
      // 先停在別則筆記：切過去時這則的版本清單才會重新讀。
      await page.goto(`${base}?view=notes&node=${ids.childB}&lens=editor`);
      await page.waitForTimeout(1500);
      await page.evaluate(fakeMany, ids.childA);
      // 在 app 裡切過去（不重新載入），版本清單跟著筆記一起載到。
      await page.evaluate((id) => {
        history.pushState(null, "", `?view=notes&node=${id}&lens=editor`);
        dispatchEvent(new PopStateEvent("popstate"));
      }, ids.childA);
      await page.waitForTimeout(1500);
      await page.locator(".note-history-link").first().click();
      await page.locator(".nh-paper").getByText("第 26 次。").waitFor();
      await page.waitForTimeout(500);
      const seen = await page.locator(".nh-days").evaluate((list) => {
        const day = list.querySelector('[aria-current="date"]').getBoundingClientRect();
        const box = list.getBoundingClientRect();
        // 捲動停在整數像素，日期的寬度不是：邊緣差不到 1px 是取整，不是在畫面外。
        return day.left > box.left - 1 && day.right < box.right + 1;
      });
      if (!seen) throw new Error("選中的那一天在畫面外");
    }],
  ],
};
