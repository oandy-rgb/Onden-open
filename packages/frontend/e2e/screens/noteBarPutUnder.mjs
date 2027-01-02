// A phone's note bar with "Put under…" (components/PhoneNoteLocation). The browser build has no server, so the
// "Waiting to sync" notice that crowds it cannot be reached here: fullstack/phoneHeadNotice.spec.ts measures that.
export default {
  name: "筆記上方的「放到…」",
  open: "?view=notes",
  steps: [
    ["打開長筆記", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByText("版面檢查用的長筆記").first().click();
    }],
  ],
};
