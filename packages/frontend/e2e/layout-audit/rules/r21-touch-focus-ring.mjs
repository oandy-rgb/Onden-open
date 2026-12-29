// R21 手指點主要區域不出焦點框：手機上用觸控點一下佔畫面很大、自己拿焦點的區域（手寫頁這類），不是輸入欄位的焦點元素不得有 outline。
// 瀏覽器自己的 `:focus-visible` 會照「之前發生過什麼」猜：先按過鍵（或打過字）再點，程式的 focus() 就算鍵盤的。所以這裡先按一下
// Shift，讓沒有記號的焦點一定畫出框。記號由 src/lib/pointerFocus.ts 加。

export default {
  id: "R21", name: "手指點畫面後出現鍵盤焦點框", severity: 2,
  when: (vp) => !!vp.mobile,
  async run(page) {
    // 主要區域＝可見、自己接焦點、不是按鈕／連結／輸入框、佔視窗四分之一以上。點它左緣空白處（不落在裡面的控制上，手寫頁也不畫下一點）。
    const points = await page.evaluate(() => {
      document.activeElement?.blur();
      const out = [];
      for (const el of document.querySelectorAll('[tabindex]:not([tabindex="-1"])')) {
        if (el.matches("a, button, input, textarea, select, [contenteditable]") || !window.__audit.visible(el)) continue;
        const r = el.getBoundingClientRect();
        const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
        if (w * h < innerWidth * innerHeight / 4) continue;
        const x = Math.max(r.left, 0) + 6, y = Math.max(r.top, 0) + h / 2;
        const top = document.elementFromPoint(x, y);
        if (top && el.contains(top) && !top.closest("a, button, input, textarea, select, [contenteditable]")) out.push({ x, y });
      }
      return out;
    });
    const hits = [];
    for (const { x, y } of points) {
      await page.keyboard.press("Shift");
      await page.touchscreen.tap(x, y);
      const hit = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el.matches("input, textarea, select, [contenteditable], .cm-content")) return null;
        const s = getComputedStyle(el);
        const ringed = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
        const r = el.getBoundingClientRect();
        const found = ringed ? { ...window.__audit.describe(el), detail: { outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` }, box: { x: r.x, y: r.y, w: r.width, h: r.height } } : null;
        el.blur();
        return found;
      });
      if (hit) hits.push(hit);
    }
    return hits;
  },
};
