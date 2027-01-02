// 日期讀不完整時要說：快速記下和收件匣都不照讀到一半的排。
export default {
  name: "日期讀完整",
  open: "?view=notes",
  steps: [
    ["打開記一筆", (page) => page.keyboard.press("Control+Shift+n")],
    ["打讀不完整的一行", (page) => page.locator(".quick-capture-textarea").fill("每週一三五 下午3點 健身")],
    ["改成每月的日子", (page) => page.locator(".quick-capture-textarea").fill("每月15號 繳房租")],
    ["只寫截止日", (page) => page.locator(".quick-capture-textarea").fill("1/5 前 交作業")],
  ],
};
