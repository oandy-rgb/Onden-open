// AI 面板：打開一則筆記旁的 AI 面板（手機是頂端「問 AI 這則筆記」打開的底部面板，桌面是資訊欄的「AI」分頁）。
// AI 是新工作區預設關閉的模組，固定資料裡也沒開，所以第二步先把它打開（和設定 › 功能裡的開關是同一個請求）。
// 固定資料裡沒有 AI 可以回答，也沒有 AI 的回覆；所以「打開 AI 模組」那步在重新載入後，把面板讀的兩個請求（誰可以回答、這則筆記的對話）換成
// 假的：一個可用的 AI，加一則已完成、帶兩個 `$$` 公式的回覆（一個把 `$$` 和公式寫在同一行，一個照規矩分行）。
// 瀏覽器版的 /api 是頁面自己的 fetch 接的（browserAppBridge），根本不經過網路，page.route 攔不到，所以包在 window.fetch 外面。
// 只在這支腳本的瀏覽器裡換，不寫進任何資料。
const ROLES = { roles: [{ actor_id: "screens-ai", handle: "helper", name: "小幫手", default_runtime: "api", runtimes: [{ kind: "api", available: true }], reason: null, model_name: null }] };
const REPLY = [
  "先看第一式 $x$：", "", "$$\\begin{aligned}", "a &= b \\\\", "&= c", "\\end{aligned}$$", "",
  "再看第二式：", "", "$$", "E = mc^{2}", "$$", "", "所以它同時 $\\alpha$ 且 **粗體** 結尾",
].join("\n");
const TURN = {
  session_id: "screens-turn", text: "寫出兩個公式", status: "completed", fail_code: null, reply: REPLY, runtime: "api", agent_name: null, answerer_seen_at: null,
  created_at: "2026-01-01T00:00:00.000Z", scope: { notes: [], tags: [] }, sources: [], suggestions: { pending: 0, accepted: 0, rejected: 0 }, pending: [],
};
export default {
  name: "AI 面板",
  open: "?view=notes",
  steps: [
    ["打開長筆記", (page, { ids, base }) => page.goto(`${base}?view=notes&node=${ids.long}&lens=editor`)],
    ["打開 AI 模組", async (page) => {
      await page.evaluate(async () => {
        const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) });
        if (!r.ok) throw new Error(`開啟 AI 模組失敗：${r.status}`);
      });
      await page.reload();
      await page.evaluate(([roles, turn]) => {
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const request = input instanceof Request ? input : null;
          const url = new URL(request ? request.url : String(input), location.href);
          const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
          if (method === "GET" && url.pathname.startsWith("/api/ai/panel-chat/")) {
            const body = url.pathname.endsWith("/roles") ? roles : { turns: [turn] };
            return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
          }
          return real(input, init);
        };
      }, [ROLES, TURN]);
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
};
