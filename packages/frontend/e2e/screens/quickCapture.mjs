// 記一筆：打開、打字、選這一筆放哪裡、回來。文字直接寫在面板上，沒有框中框；「放進：…」在標題那一列。
export default {
  name: "記一筆",
  open: "?view=notes",
  steps: [
    ["打開記一筆", (page) => page.keyboard.press("Control+Shift+n")],
    ["打三行字", (page) => page.locator(".quick-capture-textarea").fill("第一行\n第二行，想到的事情\n第三行")],
    ["選這一筆放哪裡", (page) => page.locator(".quick-capture-place").click()],
    ["返回，字還在", (page) => page.locator(".quick-capture-choosing").getByRole("button", { name: "返回" }).click()],
  ],
};
