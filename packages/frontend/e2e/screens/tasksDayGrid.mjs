// 任務頁的一天時間格：那天沒有整天行程、到期或沒時段的任務時只有時間格；有任務到期時，任務在時間格上方。
const openDay = async (page, { phone }) => {
  const tasks = page.getByRole("button", { name: "任務", exact: true }).or(page.getByRole("link", { name: "任務", exact: true }));
  await (phone ? tasks.last() : tasks.first()).click();
  if (!phone) await page.getByRole("radio", { name: "一天", exact: true }).click();
  await page.getByTestId("day-timeline").waitFor();
};

export default {
  name: "任務一天時間格",
  steps: [
    ["打開今天的一天時間格", openDay],
    ["有一件今天到期的任務", async (page, ctx) => {
      // 共用假資料沒有期限：加一件，等本機存好再重新打開。
      await page.evaluate(async () => {
        const today = new Intl.DateTimeFormat("sv-SE").format(new Date());
        await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "交範例作業", deadline: today }) });
        for (let i = 0; i < 40; i++) {
          const state = await (await fetch("/api/browser-app/state")).json();
          if (!state.unsaved) return;
          await new Promise((done) => setTimeout(done, 250));
        }
      });
      await page.reload();
      await openDay(page, ctx);
      await page.getByTestId("day-timeline").getByText("交範例作業").waitFor();
    }],
  ],
};
