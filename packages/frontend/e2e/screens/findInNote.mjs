// 「在本篇找字」逐鍵打字再關掉：打的字要整串留在框裡，關掉後不留顏色標示。
export default {
  name: "在本篇找字",
  open: "?view=notes&node=00000000-0000-4000-8000-000000000101",
  steps: [
    ["打開找字列", async (page) => {
      await page.locator(".md-editor-cm .cm-content[contenteditable=true]").first().click();
      await page.keyboard.press("Control+f");
    }],
    ["一個字一個字打「清單項目」", async (page) => {
      await page.locator(".note-find-input").fill("");
      await page.keyboard.type("清單項目", { delay: 150 });
    }],
    ["按關閉找字", (page) => page.getByRole("button", { name: "關閉找字" }).click()],
  ],
};
