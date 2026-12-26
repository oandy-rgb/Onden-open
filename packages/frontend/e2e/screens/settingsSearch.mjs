// 設定搜尋：搜一直開著的功能（白板、簡報）、搜一般設定、查無結果、清空。桌面看左側分類的深淺。
// 手機從筆記列表右上的帳號鈕進設定，桌面用頂列的齒輪。
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
};
const search = (word) => (page) => page.getByRole("searchbox", { name: "搜尋設定…" }).fill(word);

export default {
  name: "設定搜尋",
  open: "?view=notes",
  steps: [
    ["打開設定", openSettings],
    ["搜白板", search("白板")],
    ["搜簡報", search("簡報")],
    ["搜主題", search("主題")],
    ["搜查無結果的字", search("zzqx")],
    ["清空搜尋", search("")],
  ],
};
