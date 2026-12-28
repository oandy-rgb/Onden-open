// The note header where 「還沒存進這台的筆記…」 shows (components/OverviewEditor.tsx). The browser build has no live-editing room, so the
// line itself cannot be reached here: this walks the header it sits in, on a phone and a wide screen, light and dark.
export default {
  name: "裝置共編：筆記頂列",
  open: "?view=notes",
  steps: [
    ["打開長筆記（淺色）", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByText("版面檢查用的長筆記").first().click();
    }],
    ["深色", async (page) => { await page.emulateMedia({ colorScheme: "dark" }); }],
  ],
};
