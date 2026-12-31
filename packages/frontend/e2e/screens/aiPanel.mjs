// AI 面板：打開一則筆記旁的 AI 面板（手機是頂端「問 AI 這則筆記」打開的底部面板，桌面是資訊欄的「AI」分頁）。
// AI 是新工作區預設關閉的模組，固定資料裡也沒開，所以第二步先把它打開（和設定 › 功能裡的開關是同一個請求）。
// 固定資料裡沒有 AI 可以回答，也沒有 AI 的回覆；所以「打開 AI 模組」那步在重新載入後，把面板讀的兩個請求（誰可以回答、這則筆記的對話）換成
// 假的：一個可用的 AI，加一則已完成、帶兩個 `$$` 公式的回覆（一個把 `$$` 和公式寫在同一行，一個照規矩分行）。
// 瀏覽器版的 /api 是頁面自己的 fetch 接的（browserAppBridge），根本不經過網路，page.route 攔不到，所以包在 window.fetch 外面。
// 只在這支腳本的瀏覽器裡換，不寫進任何資料。
import { smallPdf } from "../browser-app/lib/pageNote.mjs";

const ROLES = { roles: [{ actor_id: "screens-ai", handle: "helper", name: "小幫手", default_runtime: "api", runtimes: [{ kind: "api", available: true }], reason: null, model_name: null }] };
const REPLY = [
  "先看第一式 $x$：", "", "$$\\begin{aligned}", "a &= b \\\\", "&= c", "\\end{aligned}$$", "",
  "再看第二式：", "", "$$", "E = mc^{2}", "$$", "", "所以它同時 $\\alpha$ 且 **粗體** 結尾",
].join("\n");
const TURN = {
  session_id: "screens-turn", text: "寫出兩個公式", status: "completed", fail_code: null, runtime: "api", agent_name: null, answerer_seen_at: null,
  created_at: "2026-01-01T00:00:00.000Z", scope: { notes: [], tags: [] }, sources: [], suggestions: { pending: 0, accepted: 0, rejected: 0 }, pending: [],
};
/** 把面板讀的兩個請求換成假的（一個可用的 AI 和 `turns`）；下一次載入頁面起生效。 */
export async function fakeAnswerer(page, turns = []) {
  // 假資料在頁面的程式跑之前就裝好（之後才裝的話，面板有時已經讀到真的「沒有 AI」）。瀏覽器版之後會換掉 window.fetch，
  // 所以用 getter 讓假資料一直包在最外面；每次讀到的是包住「當時那一個」的新函式，不會繞圈。
  await page.addInitScript(([roles, turns]) => {
    let current = window.fetch.bind(window);
    Object.defineProperty(window, "fetch", {
      configurable: true,
      set: (next) => { current = next; },
      get: () => {
        const below = current;
        return (input, init) => {
          const request = input instanceof Request ? input : null;
          const url = new URL(request ? request.url : String(input), location.href);
          const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
          if (method === "GET" && url.pathname.startsWith("/api/ai/panel-chat/")) {
            const body = url.pathname.endsWith("/roles") ? roles : { turns };
            return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
          }
          return below(input, init);
        };
      },
    });
  }, [ROLES, turns]);
}

/** The panel walk with `reply` as the AI's finished answer. */
export const panelScript = (reply, files = []) => ({
  name: "AI 面板",
  open: "?view=notes",
  steps: [
    ["打開長筆記", (page, { ids, base }) => page.goto(`${base}?view=notes&node=${ids.long}&lens=editor`)],
    ["打開 AI 模組", async (page) => {
      await page.evaluate(async () => {
        const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) });
        if (!r.ok) throw new Error(`開啟 AI 模組失敗：${r.status}`);
      });
      await fakeAnswerer(page, [{ ...TURN, reply, files }]);
      await page.reload();
      await page.getByRole("button", { name: "資訊", exact: true }).or(page.getByRole("button", { name: "問 AI 這則筆記" })).first().waitFor();
    }, { still: "模組是在背景打開的，重新載入後畫面不變；下一步才會出現 AI 的入口" }],
    ["打開 AI 面板", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "問 AI 這則筆記" }).click();
        return;
      }
      const toggle = page.getByRole("button", { name: "資訊", exact: true }).first();
      if ((await toggle.getAttribute("aria-pressed").catch(() => null)) === "false") await toggle.click();
      await page.getByRole("tab", { name: "AI" }).or(page.getByRole("button", { name: "AI", exact: true })).click();
    }],
  ],
});

/** 附加檔案：選一個 PDF，輸入框上方多一列（檔名、頁數、留到什麼時候）。檔案在裝置上讀，還沒送出就不碰伺服器。 */
const attachFile = ["附加一個 PDF", async (page) => {
  await page.getByRole("button", { name: "資料來源與指令" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: "附加檔案" }).click();
  await (await chooser).setFiles({ name: "資料結構 第七章 遞迴與動態規劃 講義.pdf", mimeType: "application/pdf", buffer: Buffer.from(smallPdf(3), "latin1") });
  await page.getByText("3 頁", { exact: false }).waitFor();
}];

const panel = panelScript(REPLY, [{ id: "screens-file", name: "作業系統 期中範圍.pdf" }]);
export default { ...panel, steps: [...panel.steps, attachFile] };
