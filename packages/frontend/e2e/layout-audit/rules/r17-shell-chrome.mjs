// R17 外框（頂欄、手機底部導覽列）有真的框：顯示著的 .app-topbar／.mobile-bottom-nav 必須有非零大小、且在視窗內。
// 為什麼要有：外框高度由幾個變數決定（styles/chrome-heights.css）；變數沒定義或算錯時，外框可能是 0 高或被推出視窗，而那時它的按鈕
// 也跟著「看不見」，其他規則（R1、R16…）只量「看得到的控制項」，量不到「整條不見了」。沉浸模式刻意把它們 display:none，不算。
export default {
  id: "R17", name: "頂欄／底部導覽列沒有真的框", severity: 1,
  async run(page, ctx) {
    return page.evaluate(({ phone }) => {
      const A = window.__audit, out = [];
      for (const sel of ['.app-topbar', '.mobile-bottom-nav']) {
        const el = document.querySelector(sel);
        if (!el || A.style(el).display === 'none') continue;
        if (sel === '.mobile-bottom-nav' && !phone) continue;
        if (sel === '.app-topbar' && getComputedStyle(el).visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        const inWindow = r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1;
        if (r.height >= 30 && r.width >= 100 && inWindow) continue;
        out.push({ ...A.describe(el), box: A.box(r), detail: { problem: r.height < 30 || r.width < 100 ? '框太小：' + A.num(r.width) + '×' + A.num(r.height) : '在視窗外', window: innerWidth + '×' + innerHeight } });
      }
      return out;
    }, { phone: !!(ctx.vp.mobile || (ctx.vp.width ?? 9999) <= 900) });
  },
};
