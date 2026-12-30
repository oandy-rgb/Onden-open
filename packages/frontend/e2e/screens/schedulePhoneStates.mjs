// 日程頁的幾種狀態，淺色與深色：今天、不是今天、有篩選（手機開篩選面板；桌面勾掉左欄的任務）、只看一個空間。
import { closeFilter, filterSheet, openFilter, otherDay, showSpan } from "../browser-app/helpers/schedulePhone.mjs";

const away = (page, phone) => phone ? otherDay(page) : page.getByRole("button", { name: "下一週" }).click();
const home = (page, phone) => page.getByRole("button", { name: phone ? "回到今天" : "今天", exact: true }).click();
const tasksTick = (page) => page.getByRole("complementary", { name: "月曆與待辦" }).getByRole("checkbox", { name: "任務" });

/** Something on today's hours, something due, and something on two other days of the week. */
const fill = (page) => page.evaluate(async () => {
  const send = (url, method, body) => fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const now = new Date();
  const day = (offset) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date(now.getTime() + offset * 86_400_000));
  const monday = -((new Date(`${day(0)}T00:00:00Z`).getUTCDay() + 6) % 7);
  const tasks = [["讀書會", { when_date: day(0), time: "10:00", until: "11:30" }], ["交報告初稿", { when_date: day(0), time: "14:00", until: "15:00" }],
    ["整理上課筆記", { when_date: day(monday) }], ["買印表機墨水", { when_date: day(monday + 6) }]];
  await send("/api/nodes", "POST", { title: "這週的事", markdown: tasks.map(([title]) => `- [ ] ${title} {task}`).join("\n") });
  const { tasks: rows } = await (await fetch("/api/bootstrap")).json();
  for (const [title, body] of tasks) await send(`/api/tasks/${rows.find((row) => row.title.includes(title)).id}`, "PATCH", body);
}).then(() => page.locator(".day-block", { hasText: "讀書會" }).waitFor());

export default {
  name: "日程頁：今天、不是今天、有篩選",
  open: "?view=tasks",
  steps: [
    ["淺色：今天", async (page, { phone }) => {
      await fill(page);
      if (phone) await page.getByRole("tab", { name: "行事曆" }).click();
      await page.emulateMedia({ colorScheme: "light" });
    }],
    ["淺色：不是今天", (page, { phone }) => away(page, phone)],
    ["淺色：有篩選", async (page, { phone }) => {
      if (!phone) return tasksTick(page).click();
      await openFilter(page);
      await filterSheet(page).getByRole("checkbox", { name: "任務" }).click();
    }],
    ["深色：今天，篩選還在", async (page, { phone }) => {
      if (phone) await closeFilter(page);
      await home(page, phone);
      await page.emulateMedia({ colorScheme: "dark" });
    }],
    ["深色：不是今天", (page, { phone }) => away(page, phone)],
    ["深色：篩選面板", async (page, { phone }) => {
      if (!phone) return tasksTick(page).click();
      await openFilter(page);
    }],
    ["深色：週", async (page, { phone }) => {
      if (!phone) return tasksTick(page).click();
      await filterSheet(page).getByRole("checkbox", { name: "任務" }).click();
      await closeFilter(page);
      await home(page, phone);
      await showSpan(page, "週");
    }],
    ["深色：月", (page, { phone }) => phone ? showSpan(page, "月") : page.getByRole("radio", { name: "月", exact: true }).click()],
    ["深色：待辦拉開", async (page, { phone }) => {
      if (!phone) return page.getByRole("radio", { name: "一天", exact: true }).click();
      await showSpan(page, "天");
      await page.locator(".cal-todo-bar").click();
    }],
    ["深色：日記", (page) => page.getByRole("tab", { name: "日記" }).click()],
    ["淺色：只看一個空間", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      if (!phone) return page.getByRole("complementary", { name: "月曆與待辦" }).getByRole("checkbox", { name: "所有成員" }).click();
      await page.getByRole("tab", { name: "行事曆" }).click();
      await page.locator(".cal-todo-dock").getByRole("button", { name: "關閉" }).click();
      await openFilter(page);
      await filterSheet(page).getByRole("checkbox", { name: "所有成員" }).click();
      await closeFilter(page);
      await page.locator(".space-filter-note").waitFor();
    }],
  ],
};
