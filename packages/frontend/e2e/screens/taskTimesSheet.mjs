// 任務單與「安排時間」：沒排過、只有時間沒有日期（給它日子）、排了四段、再排一段、打字加一段、拿掉、打勾後。

const openTodo = async (page, { phone }) => {
  const tasks = page.getByRole("button", { name: /^(任務|日程)$/ }).or(page.getByRole("link", { name: /^(任務|日程)$/ }));
  await (phone ? tasks.last() : tasks.first()).click();
  if (!phone) await page.getByRole("radio", { name: "一天", exact: true }).click();
  await page.getByTestId("day-timeline").waitFor();
};

/** Makes the tasks through the app's own routes and waits until they are saved. */
const make = (page) => page.evaluate(async () => {
  const day = (offset) => new Intl.DateTimeFormat("sv-SE").format(new Date(Date.now() + offset * 86_400_000));
  const send = async (method, path, body) => {
    const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
    return res.json();
  };
  await send("POST", "/api/tasks", { title: "整理書桌" });
  await send("POST", "/api/tasks", { title: "打電話給房東", time: "15:00", until: "16:00" });
  // Another task of today, an hour ahead of now: it shows pale on the hours while the report is arranged.
  const hour = Math.min(new Date().getHours() + 1, 22);
  await send("POST", "/api/tasks", { title: "別的任務", when_date: day(0), time: `${String(hour).padStart(2, "0")}:00`, until: `${String(hour + 1).padStart(2, "0")}:00` });
  const first = { id: "first", date: day(-1), start: "19:00", end: "20:30" };
  const task = await send("POST", "/api/tasks", { title: "寫期末報告", when_date: first.date, time: first.start, until: first.end });
  await send("PATCH", `/api/tasks/${task.id}`, { times: { from: [first], to: [first,
    { id: "a", date: day(0), start: "09:00", end: "10:00" }, { id: "b", date: day(0), start: "14:00", end: "15:30" }, { id: "c", date: day(2) }] } });
  for (let i = 0; i < 40; i++) {
    const state = await (await fetch("/api/browser-app/state")).json();
    if (!state.unsaved) return;
    await new Promise((done) => setTimeout(done, 250));
  }
});

const sheet = (page) => page.getByRole("dialog");
const openTask = async (page, { phone }, title) => {
  if (phone) await page.getByRole("button", { name: /^待辦/ }).first().click().catch(() => {});
  const row = page.getByRole("button", { name: `編輯 ${title}` }).first();
  if (!(await row.isVisible())) await page.getByRole("button", { name: /看全部/ }).first().click();
  await row.click();
  await sheet(page).getByRole("region", { name: "時間" }).waitFor();
};
const closeSheet = (page) => sheet(page).getByRole("button", { name: "關閉" }).click();

export default {
  name: "任務單與安排時間",
  steps: [
    ["打開一天時間格", openTodo],
    ["做幾個任務", async (page, ctx) => {
      await make(page);
      await page.reload();
      await openTodo(page, ctx);
    }],
    ["沒排過時間的任務", (page, ctx) => openTask(page, ctx, "整理書桌")],
    ["只有時間的任務", async (page, ctx) => {
      await closeSheet(page);
      await openTask(page, ctx, "打電話給房東");
    }],
    ["選其他，要給它日子", async (page) => {
      await sheet(page).getByRole("button", { name: "其他" }).click();
      await sheet(page).getByTestId("day-timeline").waitFor();
    }],
    ["點一天，時間跟著過去", async (page) => {
      await sheet(page).locator(".day-strip-week [data-day]").last().click();
      await sheet(page).getByText("沒有日期").first().waitFor({ state: "detached" });
      await sheet(page).getByRole("button", { name: "刪除這一段" }).waitFor();
    }],
    ["點錯了，再點另一天就跟著換", async (page) => {
      await sheet(page).locator(".day-strip-week [data-day]").nth(5).click();
      await sheet(page).getByRole("button", { name: "刪除這一段" }).waitFor();
    }],
    ["排了四段的任務", async (page, ctx) => {
      if (ctx.phone) await sheet(page).getByRole("button", { name: "返回" }).click();
      await closeSheet(page);
      await openTask(page, ctx, "寫期末報告");
    }],
    ["再排一段", async (page) => {
      await sheet(page).getByRole("button", { name: "再排一段" }).click();
      await sheet(page).getByRole("textbox", { name: "打字加一段時間" }).waitFor();
      await sheet(page).getByTestId("day-timeline").waitFor();
    }],
    ["打字加一段", async (page) => {
      const box = sheet(page).getByRole("textbox", { name: "打字加一段時間" });
      await box.fill("明天 19 點到 20 點半");
      await box.press("Enter");
      await sheet(page).getByRole("button", { name: "刪除這一段" }).waitFor();
    }],
    ["拿掉剛加的那一段", async (page) => {
      await sheet(page).getByRole("button", { name: "刪除這一段" }).click();
      await sheet(page).getByRole("button", { name: "刪除這一段" }).waitFor({ state: "detached" });
    }],
    ["先擱著", async (page, ctx) => {
      if (ctx.phone) await sheet(page).getByRole("button", { name: "返回" }).click();
      await sheet(page).getByRole("button", { name: "更多" }).click();
      await page.getByRole("menuitem", { name: "先擱著" }).click();
      // The time two days ahead goes; which of today's have passed depends on the hour, so the shot is not waited on for those.
      await sheet(page).getByText("不指定時間").waitFor({ state: "detached" });
    }],
    ["復原", async (page) => {
      await page.getByRole("button", { name: "復原" }).last().click();
      await sheet(page).getByText("不指定時間").waitFor();
    }],
    ["打勾後", async (page) => {
      await sheet(page).getByRole("button", { name: "標為已完成" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    }],
  ],
};
