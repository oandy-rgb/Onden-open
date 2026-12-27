// 記一筆讀出日期：送出前看得到日期和星期（跨年加年份）、點了能改；存完游標在框內，存好的日期也能改。
const box = (page) => page.locator(".quick-capture-textarea");
const day = (page) => page.locator("button.quick-capture-day");
const nextWeek = (page) => page.getByRole("button", { name: "下一週", exact: true }).click();

export default {
  name: "記一筆的日期",
  open: "?view=notes",
  steps: [
    ["打開記一筆", (page) => page.keyboard.press("Control+Shift+n")],
    ["打一行有日期的字", (page) => box(page).fill("明天 打給牙醫")],
    ["點日期", async (page, { phone }) => {
      const { height } = await day(page).boundingBox();
      if (phone && height < 44) throw new Error(`the day is ${height}px tall, too small to tap`);
      await day(page).click();
    }],
    ["選下一週", nextWeek],
    ["按儲存", (page) => page.locator(".quick-capture-save").click()],
    ["游標在框內，直接打下一筆", async (page) => {
      await page.waitForFunction(() => document.querySelector(".quick-capture-saved"));
      if (!(await box(page).evaluate((el) => el === document.activeElement))) throw new Error("the cursor left the box after saving");
    }, { still: "只檢查游標位置" }],
    ["點存好的日期", (page) => day(page).click()],
    ["改成今天", async (page) => {
      await page.getByRole("button", { name: "今天", exact: true }).click();
      await page.waitForFunction(() => document.activeElement?.classList.contains("quick-capture-textarea"));
    }],
  ],
};
