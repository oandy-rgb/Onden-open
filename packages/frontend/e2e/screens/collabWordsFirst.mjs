// An open note with typing, as the live-editing part (modules/collab/CollabBridge.tsx) sits beside it. The browser build has no
// live-editing room, so the wait for unsent words cannot be reached here: this walks the editor it waits beside.
export default {
  name: "打字中的筆記（共編接手前）",
  open: "?view=notes",
  steps: [
    ["打開長筆記", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByText("版面檢查用的長筆記").first().click();
    }],
    ["在開頭打字", async (page) => {
      await page.locator(".cm-content").first().click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.type("先送這句\n");
    }],
  ],
};
