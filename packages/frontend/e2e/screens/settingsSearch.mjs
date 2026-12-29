// 設定搜尋：搜一直開著的功能（白板、簡報）、搜一般設定、查無結果、清空。桌面看左側分類的深淺。
// 手機從「更多」的帳號進設定，桌面用頂列的齒輪。
import { openSettings as openPhoneSettings } from "../browser-app/helpers/phoneShell.mjs";

const openSettings = async (page, { phone }) => {
  if (phone) await openPhoneSettings(page);
  else await page.locator(".app-topbar .topbar-settings").click();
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
