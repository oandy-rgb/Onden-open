// 一個任務排好幾段時間：同一天兩段各自一塊，任務清單只有一列並寫「還有幾段」。建立第二段的畫面還沒做，用路由加。
const openSchedule = async (page, { phone }) => {
  const tasks = page.getByRole("button", { name: /^(任務|日程)$/ }).or(page.getByRole("link", { name: /^(任務|日程)$/ }));
  await (phone ? tasks.last() : tasks.first()).click();
  if (!phone) await page.getByRole("radio", { name: "一天", exact: true }).click();
  await page.getByTestId("day-timeline").waitFor();
};

export default {
  name: "任務排好幾段時間",
  steps: [
    ["打開今天的一天時間格", openSchedule],
    ["一個任務排在今天兩段和明天", async (page, ctx) => {
      await page.evaluate(async () => {
        const day = (offset) => new Intl.DateTimeFormat("sv-SE").format(new Date(Date.now() + offset * 86_400_000));
        const send = async (method, path, body) => {
          const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
          return res.json();
        };
        const task = await send("POST", "/api/tasks", { title: "寫期末報告", when_date: day(0), time: "09:00", until: "10:00" });
        const first = { id: "first", date: day(0), start: "09:00", end: "10:00" };
        await send("PATCH", `/api/tasks/${task.id}`, { times: { from: [first], to: [first,
          { id: "a", date: day(0), start: "14:00", end: "15:30" }, { id: "b", date: day(1), start: "10:00" }] } });
        for (let i = 0; i < 40; i++) {
          const state = await (await fetch("/api/browser-app/state")).json();
          if (!state.unsaved) return;
          await new Promise((done) => setTimeout(done, 250));
        }
      });
      await page.reload();
      await openSchedule(page, ctx);
      await page.getByTestId("day-timeline").getByText("寫期末報告").first().waitFor();
    }],
  ],
};
