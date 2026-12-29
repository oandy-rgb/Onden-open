// 本機版的說明視窗多一行「沒有網路打不打得開」（browserApp/KeptProgramLine.tsx）：打開帳號選單，按存檔狀態那一行。
import { openAccount } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "本機版能不能離線打開",
  open: "?view=tasks",
  steps: [
    ["打開帳號選單", (page, { phone }) => phone ? openAccount(page) : page.locator(".user-chip").first().click()],
    ["打開本機版說明", (page) => page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click()],
  ],
};
