// 日記裡的重複任務：框勾完一次，行換成下一次的空框；同一個框再勾一次，下一次不會被完成，畫面說明要到任務頁勾。
export default {
  name: "日記裡重複任務的框勾兩次",
  open: "?view=notes",
  steps: [
    ["打開今天的日記，裡面有一個每天重複的任務", async (page, { base }) => {
      const id = await page.evaluate(async () => {
        const send = async (url, method, body) => {
          const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          if (!r.ok) throw new Error(`${url} → ${r.status}`);
          return r.json();
        };
        const now = new Date();
        const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
        const note = await send("/api/nodes", "POST", { title: today, markdown: "- [ ] 跑步 {task}\n" });
        const rows = (v) => v && typeof v === "object" ? (v.title === "跑步" && v.id ? [v] : Object.values(v).flatMap(rows)) : [];
        const task = rows(await (await fetch("/api/tasks/agenda")).json())[0];
        await send(`/api/tasks/${task.id}`, "PATCH", { when_date: today, recur: "1d" });
        return note.id;
      });
      await page.waitForTimeout(3000); // 重新載入前讓本機資料庫寫完
      await page.goto(`${base}?view=notes&node=${id}&lens=editor`);
      await page.locator(".cm-task-box").first().waitFor();
      await page.waitForTimeout(1500);
    }],
    ["勾一次框，行換成下一次", async (page) => {
      await page.locator(".cm-task-box").first().click();
      await page.waitForTimeout(3500);
    }, { still: "勾完行指到下一次，框又是空的" }],
    ["同一個框再勾一次", async (page) => {
      await page.locator(".cm-task-box").first().click();
      await page.getByText("要提早完成，請到任務頁勾").waitFor();
    }],
  ],
};
