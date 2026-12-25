// 互動講解：筆記預覽裡的 explainer 區塊（按「執行」、拉滑桿、按下一步），和 AI 回答裡的同一種區塊。
// 功能預設關閉，所以第一步先打開（和設定 › 功能的開關是同一個請求）。AI 的回覆是假的（只換這支腳本的瀏覽器裡的 fetch，見 aiPanel.mjs）。
const SEARCH = `const list = [2, 5, 8, 12, 16, 23, 38, 56, 72, 91];
const want = Number(choice("要找的數字", ["23", "72", "5"]));
const step = slider("第幾步", 1, 4, 1);
let low = 0, high = list.length - 1, mid = 0, done = false;
for (let k = 1; k <= step && !done; k++) {
  if (k > 1) { if (list[mid] < want) low = mid + 1; else high = mid - 1; }
  mid = Math.floor((low + high) / 2);
  done = list[mid] === want;
}
canvas(400, 90);
list.forEach((value, i) => {
  const out = i < low || i > high;
  rect(i * 40 + 2, 20, 36, 36, { fill: i === mid ? (done ? "green" : "yellow") : "none", stroke: out ? "muted" : "accent" });
  label(i * 40 + 20, 43, value, { align: "middle", fill: out ? "muted" : "ink" });
});
label(mid * 40 + 20, 76, "中間", { align: "middle", fill: "muted" });
say(done ? "找到了。" : "中間是 " + list[mid] + "，" + (list[mid] < want ? "往右找。" : "往左找。"));`;
const NOTE = ["二分搜尋每一步丟掉一半。按「執行」，再拉「第幾步」。", "", "```explainer", SEARCH, "```"].join("\n");
const ANSWER = ["拉一下數量，看兩種找法最多要比幾次：", "", "```explainer",
  'const n = slider("資料筆數", 8, 1024, 64, 8);', 'const half = Math.ceil(Math.log2(n + 1));', "canvas(360, 90);",
  'label(0, 20, "一個一個找：" + n + " 次");', 'rect(0, 28, 360 * n / 1024, 12, { fill: "red", stroke: "none" });',
  'label(0, 64, "二分搜尋：" + half + " 次");', 'rect(0, 72, Math.max(3, 360 * half / 1024), 12, { fill: "green", stroke: "none" });', "```"].join("\n");
const NOTE_ID = "5c8d2a10-7b1e-4f6a-9d21-0e7c4a1b9f31";
const ROLES = { roles: [{ actor_id: "screens-ai", handle: "helper", name: "小幫手", default_runtime: "api", runtimes: [{ kind: "api", available: true }], reason: null, model_name: null }] };
const TURN = {
  session_id: "screens-turn", text: "畫給我看為什麼比較快", status: "completed", fail_code: null, reply: ANSWER, runtime: "api", agent_name: null, answerer_seen_at: null,
  created_at: "2026-01-01T00:00:00.000Z", scope: { notes: [], tags: [] }, sources: [], suggestions: { pending: 0, accepted: 0, rejected: 0 }, pending: [],
};

export default {
  name: "互動講解",
  open: "?view=notes",
  steps: [
    ["打開功能、放一則範例筆記", async (page, { base }) => {
      await page.evaluate(async ([id, markdown]) => {
        const send = async (method, url, body) => {
          const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          if (!r.ok) throw new Error(`${url} ${r.status}`);
        };
        for (const module of ["explainers", "ai"]) await send("PATCH", "/api/workspace/modules", { module, imported: true });
        await send("POST", "/api/nodes", { id, title: "二分搜尋", markdown });
      }, [NOTE_ID, NOTE]);
      await page.goto(`${base}?view=notes&node=${NOTE_ID}&lens=editor`);
      await page.getByText("二分搜尋每一步").first().waitFor({ timeout: 60_000 });
    }],
    ["切到預覽", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "更多動作" }).first().click();
        await page.getByRole("menuitem", { name: "預覽" }).or(page.getByRole("button", { name: "預覽", exact: true })).first().click();
        return;
      }
      await page.getByRole("radio", { name: "預覽" }).or(page.getByRole("button", { name: "預覽", exact: true })).click();
    }],
    ["按「執行」", (page) => page.getByRole("button", { name: "執行", exact: true }).click()],
    ["拉到第 3 步", (page) => page.getByRole("slider", { name: "第幾步" }).fill("3")],
    ["打開 AI 面板（假的回覆）", async (page, { phone }) => {
      await page.evaluate(([roles, turn]) => {
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const request = input instanceof Request ? input : null;
          const url = new URL(request ? request.url : String(input), location.href);
          if ((init?.method ?? request?.method ?? "GET").toUpperCase() === "GET" && url.pathname.startsWith("/api/ai/panel-chat/")) {
            const body = url.pathname.endsWith("/roles") ? roles : { turns: [turn] };
            return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
          }
          return real(input, init);
        };
      }, [ROLES, TURN]);
      if (phone) return page.getByRole("button", { name: "問 AI 這則筆記" }).click();
      const toggle = page.getByRole("button", { name: "資訊", exact: true }).first();
      if ((await toggle.getAttribute("aria-pressed").catch(() => null)) === "false") await toggle.click();
      await page.getByRole("tab", { name: "AI" }).or(page.getByRole("button", { name: "AI", exact: true })).click();
    }],
    ["在回答裡按「執行」", (page) => page.getByRole("button", { name: "執行", exact: true }).last().click()],
  ],
};
