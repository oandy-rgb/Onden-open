// 帶日期字的一句話在記一筆裡：下面那行「會存成任務」要是整句，不剝掉日期字。
export default {
  name: "記一筆保留整句",
  open: "?view=notes",
  steps: [
    ["打開記一筆", (page) => page.keyboard.press("Control+Shift+n")],
    ["打一句帶日期字的話", (page) => page.locator(".quick-capture-textarea").fill("他說後天會到，我不信")],
  ],
};
