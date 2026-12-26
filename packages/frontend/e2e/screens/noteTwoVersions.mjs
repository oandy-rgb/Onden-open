// 有兩個版本的筆記：筆記上方的提示行、比較畫面、三個選擇。兩台裝置各改過的狀態在一份建置上做不出來，所以這裡讓伺服器的回答是固定的假資料
// （同步回應多帶這則的 id、版本清單與選擇的回應）；畫面、資料層與同步那一段是真的。回答帶著「留現在這版」與「改用另一版」各自不放進去的段落，圖上看得到。
const MINE = "## 讀書計畫\n\n週一讀第一章。\n\n週三做習題 1 到 5。\n\n週五整理筆記。\n";
const OTHER = "## 讀書計畫\n\n週一讀第一章。\n\n週四做習題 1 到 10。\n\n週五整理筆記。\n";

const fake = (page, id) => page.evaluate(({ id, mine, other }) => {
  const real = window.fetch.bind(window);
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === `/api/sync/conflicts/${id}`) {
      return json({ note_id: id, token: "t", parts: ["text"], can_resolve: true, current: { title: "讀書計畫", text: mine }, versions: [{ id: "v", title: null, text: other, drops: ["週三做習題 1 到 5。"] }], keep_drops: ["週四做習題 1 到 10。"], both_drops: [] });
    }
    if (url.pathname === `/api/sync/conflicts/${id}/resolve`) return json({ resolved: true, undo_event_id: null });
    const answer = await real(input, init);
    if (url.pathname !== "/api/sync" || !answer.ok) return answer;
    return json({ ...(await answer.json()), note_conflicts: window.__twoVersionsDone ? [] : [id] });
  };
}, { id, mine: MINE, other: OTHER });

export default {
  name: "一則筆記有兩個版本",
  open: "?view=notes",
  steps: [
    ["打開有兩個版本的筆記", async (page, { ids, base }) => {
      // 畫面上的筆記和比較畫面的「現在這版」是同一段字
      await page.evaluate(async ({ id, mine }) => {
        const r = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "讀書計畫", markdown: mine }) });
        if (!r.ok) throw new Error(`PATCH → ${r.status}`);
      }, { id: ids.childA, mine: MINE });
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".note-heading").first().waitFor();
      await fake(page, ids.childA);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByText("這則有兩個版本。").waitFor();
    }],
    ["按比較", async (page) => {
      await page.getByRole("button", { name: "比較", exact: true }).click();
      await page.getByRole("button", { name: "兩版的字都留" }).waitFor();
    }],
    ["深色的比較畫面", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["關掉比較，深色的提示行", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "兩版的字都留" }).waitFor({ state: "detached" });
    }],
    ["回淺色，打開比較按留現在這版", async (page) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.getByRole("button", { name: "比較", exact: true }).click();
      await page.evaluate(() => { window.__twoVersionsDone = true; });
      await page.getByRole("button", { name: "留現在這版" }).click();
      await page.getByText("這則有兩個版本。").waitFor({ state: "detached" });
    }],
  ],
};
