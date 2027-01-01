// 設定 › 資料與備份 › 從備份還原，遇到中斷過的那份：先是「正在移除」，移除不完才說還有一部分留著。
// 瀏覽器版沒辦法讓伺服器半途斷掉，所以這裡只把「開始還原」和「問進度」兩個回應換成假的工作；檔案、預覽都是真的。
import base from "./fullBackupRestore.mjs";

const fakeInterruptedJob = () => {
  const real = window.fetch.bind(window);
  const job = {
    id: "00000000-0000-4000-8000-000000000001", upload_id: "u", space_id: "s", mode: "merge", status: "running", phase: "undoing", done: 0, total: 0,
    event_id: "1", error: null, error_status: null, rolled_back: false, result: null, retryable: false, created_at: "2026-10-18T10:00:00Z", updated_at: "2026-10-18T10:00:00Z",
  };
  const over = new Promise((resolve) => { window.__undoGaveUp = resolve; });
  const answer = (body, status) => new Response(JSON.stringify({ job: body }), { status, headers: { "content-type": "application/json" } });
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    if (/\/api\/backup\/restore\/[^/]+\/apply$/.test(url)) return answer(job, 202);
    if (url.includes("/api/backup/restore/jobs/")) {
      await over;
      return answer({ ...job, status: "failed", error: "interrupted", error_status: 500 }, 200);
    }
    return real(input, init);
  };
};

export default {
  name: "中斷的還原正在移除",
  open: base.open,
  steps: [
    ...base.steps.slice(0, 3),
    ["確認後，正在移除中斷那次加進來的內容", async (page) => {
      await page.evaluate(fakeInterruptedJob);
      await page.getByRole("alertdialog").getByRole("button", { name: /^(救回|還原)$/ }).click();
      await page.getByRole("progressbar", { name: "還原進度" }).scrollIntoViewIfNeeded();
    }],
    ["移除不完，說明還有一部分留著", async (page) => {
      await page.evaluate(() => window.__undoGaveUp());
      const alert = page.getByRole("alert").filter({ hasText: /還原|伺服器/ }).first();
      await alert.waitFor({ timeout: 10_000 });
      await alert.scrollIntoViewIfNeeded();
    }],
  ],
};
