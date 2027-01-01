// 「AI」頁的假資料：固定資料裡沒有 AI 在回答，所以把頁面讀的那一個請求換成假的（瀏覽器版的 /api 是頁面自己的
// fetch 接的，page.route 攔不到，寫法同 e2e/screens/aiPanel.mjs）。只在呼叫它的那個瀏覽器分頁裡換，下一次載入起生效。

/** AI 是新工作區預設關閉的模組。 */
export const enableModules = (page, modules) => page.evaluate(async (modules) => {
  for (const module of modules) {
    const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module, imported: true }) });
    if (!r.ok) throw new Error(`開啟模組 ${module} 失敗：${r.status}`);
  }
}, modules);

const at = new Date().toISOString();
const row = (over) => ({
  session_id: "s1", node_id: "n1", title: "讀書計畫", kind: "mention", block_id: null, status: "running", runtime: "api", fail_code: null,
  agent_name: "小幫手", answerer_seen_at: null, created_at: new Date(Date.now() - 120_000).toISOString(), finished_at: null,
  step: { what: "read", title: "作業系統講義" }, pending: null, ...over,
});
const WORK = [
  row({}),
  row({ session_id: "s2", title: "一則標題很長很長很長很長很長很長很長很長很長很長很長很長的筆記", runtime: "mcp", status: "queued", step: null }),
  row({ session_id: "s5", title: "英文報告大綱", runtime: "mcp", status: "queued", step: null, answerer_seen_at: at, created_at: at }),
  row({ session_id: "s3", title: "週報", status: "completed", finished_at: at, step: null, pending: { count: 3, node_id: "n1" } }),
  row({ session_id: "s6", title: "線性代數筆記", status: "completed", finished_at: at, step: null }),
  row({ session_id: "s4", title: "演算法作業", status: "failed", fail_code: "timed_out", finished_at: at, step: null }),
];

export const fakeAiWork = (page) => page.addInitScript((sessions) => {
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
        if (method === "GET" && url.pathname === "/api/agent-sessions" && !url.search) {
          return Promise.resolve(new Response(JSON.stringify({ sessions }), { status: 200, headers: { "content-type": "application/json" } }));
        }
        return below(input, init);
      };
    },
  });
}, WORK);
