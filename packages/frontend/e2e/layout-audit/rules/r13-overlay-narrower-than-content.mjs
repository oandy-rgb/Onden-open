// R13 浮層的寬度不小於它的內容：內容比浮層寬（scrollWidth 大於 clientWidth），字會被切掉或要橫向捲動。
// 只在平板組（`run.mjs --set tablet`）跑，理由見 R12。
import { OVERLAY_SELECTOR } from "./overlays.mjs";
export default {
  id: "R13", name: "浮層比內容窄", severity: 1,
  when: (vp) => !!vp.tablet,
  async run(page) {
    return page.evaluate((selector) => {
      const A = window.__audit, out = [];
      for (const el of document.querySelectorAll(selector)) {
        if (!A.visible(el)) continue;
        const wide = el.scrollWidth - el.clientWidth;
        if (wide <= 1) continue;
        const s = getComputedStyle(el);
        out.push({ ...A.describe(el), box: A.box(el.getBoundingClientRect()), detail: { overlayWidth: el.clientWidth, contentWidth: el.scrollWidth, widerBy: wide, overflowX: s.overflowX } });
      }
      return out;
    }, OVERLAY_SELECTOR);
  },
};
