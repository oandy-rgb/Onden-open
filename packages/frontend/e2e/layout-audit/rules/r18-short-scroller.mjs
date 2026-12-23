// R18 手機上可直向捲動的區域太矮：內容超出、要捲才看得到，露出來的高度卻放不下約三列。
// 只看「捲得到」不夠（R4 因此放過了任務頁只露出一列多的「待辦」抽屜）。
export default {
  id: "R18", name: "可直向捲動的區域露出不到三列", severity: 1,
  when: (vp) => !!vp.mobile,
  async run(page) {
    return page.evaluate(() => {
      const ROWS = 3;
      // 量不到重複子項時的一列：手機點擊目標的 44px（R7 同一個數字），最小的可操作列。
      const FALLBACK_ROW = 44;
      // 比兩個點擊目標還高的重複子項是卡片或段落，不是列；不拿它的全高去要求三倍。
      const MAX_ROW = 88;
      const A = window.__audit, out = [];
      const root = A.scopeRoot();

      // 這個區域裡實際重複的列：同一個父層底下同標籤、同 class、上下排開至少三個。取佔高度最多的那一組，用中位數。
      function repeatedRow(el) {
        let best = null;
        for (const parent of [el, ...el.querySelectorAll("*")]) {
          if (parent.closest("svg")) continue;
          const groups = Map.groupBy([...parent.children].filter((k) => A.isShown(k) && !["absolute", "fixed"].includes(A.style(k).position)), (k) => k.tagName + "." + k.classList[0]);
          for (const group of groups.values()) {
            const boxes = group.map((k) => k.getBoundingClientRect()).filter((r) => r.height > 0);
            if (new Set(boxes.map((r) => Math.round(r.top))).size < ROWS) continue; // 橫排的籤、同一行的格子不是列
            const total = boxes.reduce((sum, r) => sum + r.height, 0);
            if (!best || total > best.total) best = { total, height: boxes.map((r) => r.height).sort((a, b) => a - b)[Math.floor(boxes.length / 2)] };
          }
        }
        return best?.height ?? null;
      }
      // 版面給它的高度：自己的框，再被不能捲的裁切祖先切掉；能捲的祖先只限制「一次最多看到多少」（捲外層就看得到）。
      function layoutHeight(el) {
        let { top, bottom } = el.getBoundingClientRect();
        let cap = Math.min(el.clientHeight, innerHeight);
        for (const p of A.clippers(el)) {
          const o = A.style(p).overflowY, r = p.getBoundingClientRect();
          if (o === "hidden" || o === "clip") { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
          else if (o === "auto" || o === "scroll") cap = Math.min(cap, p.clientHeight);
        }
        return Math.max(0, Math.min(cap, bottom - top));
      }
      // 被別的層（底部列、停靠面板）蓋住的高度。取三條直線裡露出最多的一條，浮著的小按鈕不算把整塊蓋掉。
      function covered(el) {
        const r = A.visibleRect(el);
        if (!r) return null;
        let seen = 0, samples = 0;
        for (const at of [0.25, 0.5, 0.75]) {
          let n = 0, count = 0;
          for (let y = r.top + 1; y < r.bottom; y += 2, count++) { const hit = document.elementFromPoint(r.left + r.width * at, y); if (hit && el.contains(hit)) n++; }
          if (n > seen) seen = n;
          samples = count;
        }
        if (!seen) return null; // 整塊在別的層後面（例如全版面板後面的行事曆）：現在不是使用者在看的東西
        return Math.max(0, (samples - seen) * 2);
      }

      for (const el of root.querySelectorAll("*")) {
        // 輸入框（textarea、select、可編輯元素本身）的高度是它自己的行數，不是一份要瀏覽的清單。
        if (el.matches("textarea, select, input, [contenteditable=true]") || el.closest("svg, canvas, [data-audit-ignore]")) continue;
        const s = A.style(el);
        if (s.overflowY !== "auto" && s.overflowY !== "scroll") continue;
        // 只橫向捲的條（程式碼、表格、分頁列）在 CSS 上也是 overflow-y:auto，但直向沒有超出。
        if (el.scrollHeight <= el.clientHeight + 1 || !A.visible(el)) continue;
        const hidden = covered(el);
        if (hidden === null) continue;
        const measured = repeatedRow(el);
        // 沒有重複子項的預排文字（程式碼區塊），一列就是一行字。
        const line = s.whiteSpace.startsWith("pre") ? parseFloat(s.lineHeight) || null : null;
        const row = measured ? Math.min(measured, MAX_ROW) : line ?? FALLBACK_ROW;
        // 全部內容本來就不到三列時，只要求看得到全部。
        const need = Math.min(row * ROWS, el.scrollHeight);
        const shown = Math.max(0, layoutHeight(el) - hidden);
        // 藏起來的不到半列（例如提示訊息多出幾 px）：沒有「要捲才看得到的內容」可言。
        if (shown + 2 >= need || el.scrollHeight - shown < row / 2) continue;
        out.push({ ...A.describe(el), box: A.box(el.getBoundingClientRect()), detail: { problem: "內容 " + el.scrollHeight + "px，只露出 " + A.num(shown) + "px，放不下三列", row: A.num(row), rowFrom: measured ? "重複子項" : line ? "行高" : "固定下限", need: A.num(need) } });
      }
      return out;
    });
  },
};
