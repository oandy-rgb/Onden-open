// 「誰來回答」的選擇會被記住：打開一則筆記旁的 AI 面板（手機是頂端「問 AI 這則筆記」的底部面板，桌面是資訊欄的「AI」分頁），
// 再換到另一則筆記、換回來，面板仍然在。誰回答寫在空輸入框的淡字裡，換人在「＋」或「/」選單。AI 是新工作區預設關閉的模組，所以第二步先把它打開
// （和設定 › 功能裡的開關是同一個請求）。固定假資料裡沒有設定任何 AI，面板只會說沒有 AI 可回答，輸入框本身不會出現，
// 所以這支腳本只走到面板、並換筆記再換回；「選了第二位 → 換筆記 → 換回來仍是第二位」由元件測試 aiAnswererPick.test.tsx 負責。
import { IDS } from "../layout-audit/seed.mjs";

const openPanel = async (page, { phone }) => {
  if (phone) {
    await page.getByRole("button", { name: "問 AI 這則筆記" }).click();
    return;
  }
  const toggle = page.getByRole("button", { name: "資訊", exact: true }).first();
  if ((await toggle.getAttribute("aria-pressed").catch(() => null)) === "false") await toggle.click();
  await page.getByRole("tab", { name: "AI" }).or(page.getByRole("button", { name: "AI", exact: true })).click();
};

export default {
  name: "AI 面板的回答者選擇",
  open: `?view=notes&node=${IDS.long}&lens=editor`,
  steps: [
    ["打開 AI 模組", async (page) => {
      await page.evaluate(async () => {
        const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) });
        if (!r.ok) throw new Error(`開啟 AI 模組失敗：${r.status}`);
      });
      await page.reload();
      await page.getByRole("button", { name: "資訊", exact: true }).or(page.getByRole("button", { name: "問 AI 這則筆記" })).first().waitFor();
    }, { still: "模組是在背景打開的，重新載入後畫面不變；下一步才會出現 AI 的入口" }],
    ["打開 AI 面板", openPanel],
    ["換到另一則筆記", (page, { ids, base }) => page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`)],
    ["換回來，AI 面板再打開", async (page, { ids, base, phone }) => {
      await page.goto(`${base}?view=notes&node=${ids.long}&lens=editor`);
      await openPanel(page, { phone });
    }],
  ],
};
