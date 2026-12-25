// 設定 › 資料與備份 › 從備份還原：選一個完整備份（當場用同一份假資料下載的）、看選項與預覽、確認框、還原的結果。
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
};

const panel = (page) => page.getByLabel("備份還原預覽");

export default {
  name: "從完整備份還原",
  open: "?view=notes",
  steps: [
    ["打開資料與備份", async (page, ctx) => {
      await openSettings(page, ctx);
      await page.locator('[data-tab="data"]').first().click();
      // 說明和按鈕在按開的那一步
      await page.getByRole("button", { name: "從備份還原", exact: true, expanded: false }).click();
    }],
    ["選一個備份檔", async (page) => {
      const zip = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch("/api/backup/full.zip")).arrayBuffer())));
      await page.getByLabel("完整備份檔").setInputFiles({ name: "backup.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
      await panel(page).getByText(/^新增筆記：\d+$/).waitFor({ timeout: 60_000 });
      await panel(page).locator("fieldset").scrollIntoViewIfNeeded();
    }],
    ["按還原，看確認框", async (page) => {
      await panel(page).getByRole("button", { name: /^(救回|還原)$/ }).click();
    }],
    ["確認", async (page) => {
      await page.getByRole("alertdialog").getByRole("button", { name: /^(救回|還原)$/ }).click();
      const result = page.getByRole("status", { name: "還原結果" });
      // 改前的版本沒有結果可看：等到檔案選擇鈕回來。
      await result.or(page.getByRole("button", { name: "選擇檔案…" })).first().waitFor({ timeout: 60_000 });
      await result.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
    }],
  ],
};
