// 日期過了、還在等回覆的任務列在「待辦」的「隨時」；刪掉還有之後任務的日記會先問。任務與日記是編的假資料。

const DAY = "2026-01-05";
const NOTE = "00000000-0000-4000-8000-0000000f0001";

/** A journal with a task still ahead, and a task waiting on someone whose day has passed, saved through the app's own API. */
const seed = (page) => page.evaluate(async ({ day, note }) => {
  const send = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${path} ${r.status}`);
    return r.json();
  };
  await send("POST", "/api/nodes", { id: note, title: day, markdown: "- [ ] 交期末報告 {task}" });
  const agenda = await (await fetch("/api/tasks/agenda")).json();
  const line = Object.values(agenda.buckets).flat().find((task) => task.title === "交期末報告");
  await send("PATCH", `/api/tasks/${line.id}`, { when_date: "2030-01-02" });
  const waiting = await send("POST", "/api/tasks", { title: "等老師回信", when_date: "2026-01-02" });
  await send("PATCH", `/api/tasks/${waiting.id}`, { status: "waiting" });
  for (let i = 0; i < 40; i++) {
    if (!(await (await fetch("/api/browser-app/state")).json()).unsaved) return;
    await new Promise((done) => setTimeout(done, 250));
  }
}, { day: DAY, note: NOTE });

export default {
  name: "任務不該不見",
  open: "?view=tasks",
  steps: [
    ["打開日程頁的待辦", async (page, { phone }) => {
      await seed(page);
      await page.reload();
      if (phone) {
        await page.getByRole("tab", { name: "行事曆" }).click();
        await page.getByRole("button", { name: /^待辦/ }).click();
      }
      await page.getByRole("region", { name: "待辦" }).waitFor();
    }],
    ["看全部的隨時", async (page) => {
      const anytime = page.getByRole("region", { name: /^隨時/ });
      await anytime.getByRole("button", { name: /看全部/ }).click();
      await anytime.getByText("等老師回信").scrollIntoViewIfNeeded();
    }],
    ["打開那天的日記", async (page) => {
      const url = new URL(page.url());
      url.searchParams.set("view", "notes");
      url.searchParams.set("node", NOTE);
      url.searchParams.set("lens", "editor");
      await page.goto(url.href);
      await page.getByRole("button", { name: "更多動作" }).first().waitFor();
    }],
    ["打開更多動作", (page) => page.getByRole("button", { name: "更多動作" }).first().click()],
    ["刪除，先被問", async (page) => {
      await page.getByRole("menuitem", { name: /刪除/ }).click();
      await page.getByRole("alertdialog").waitFor();
    }],
    ["按取消，日記還在", (page) => page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click()],
  ],
};
