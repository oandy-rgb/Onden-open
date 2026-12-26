// 指令面板「建立筆記：…」和會議範本：建出來就有標題或內文，不等它打開就打字，整句都在新筆記內文的最後 (#3273)。
const openPalette = async (page, query) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.type(query);
};
export default {
  name: "指令面板建立後馬上打字",
  open: "?view=notes",
  steps: [
    ["打開指令面板，打一個新標題", (page) => openPalette(page, "週末要買的東西")],
    ["按「建立筆記」，馬上打字", async (page) => {
      await page.getByText("建立筆記：週末要買的東西").click();
      await page.keyboard.type("abcdefghijklmnopqrstuvwxyz", { delay: 30 });
    }],
    ["再打開指令面板，找會議記錄範本", (page) => openPalette(page, "會議記錄")],
    ["用範本建立，馬上打字", async (page) => {
      await page.getByText("從範本新增：會議記錄").first().click();
      await page.keyboard.type("zyxwvutsrqponmlkjihgfedcba", { delay: 30 });
    }],
    ["切到預覽，再打開指令面板打一個新標題", async (page) => {
      await page.keyboard.press("Control+e");
      await openPalette(page, "預覽時記下的事");
    }],
    ["按「建立筆記」，馬上打字（打開後是編輯畫面）", async (page) => {
      await page.getByText("建立筆記：預覽時記下的事").click();
      await page.keyboard.type("abcdefghijklmnopqrstuvwxyz0123456789", { delay: 40 });
    }],
  ],
};
