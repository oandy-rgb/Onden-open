// R12 浮層（對話框、選單、底部面板、彈出清單）不超出視窗：外框的四邊都在視窗內。
// 超出的部分看不到也點不到；鍵盤打開時視窗只剩約 372px 高，就是這一條最先壞的地方（浮層比視窗高、底下的按鈕出了視窗）。
// 只在平板組（`run.mjs --set tablet`）跑：主審核的基準只准減少，不能再加新規則的新違規。
import { OVERLAY_SELECTOR } from "./overlays.mjs";
export default {
  id: "R12", name: "浮層超出視窗", severity: 1,
  when: (vp) => !!vp.tablet,
  async run(page) {
    return page.evaluate((selector) => {
      const A = window.__audit, out = [];
      for (const el of document.querySelectorAll(selector)) {
        if (!A.visible(el) || el.parentElement?.closest(selector)) continue; // the outermost overlay only
        const r = el.getBoundingClientRect();
        const over = { left: Math.max(0, -r.left), top: Math.max(0, -r.top), right: Math.max(0, r.right - innerWidth), bottom: Math.max(0, r.bottom - innerHeight) };
        if (Object.values(over).every((n) => n <= 1)) continue;
        out.push({ ...A.describe(el), box: A.box(r), detail: { window: innerWidth + "×" + innerHeight, overlay: Math.round(r.width) + "×" + Math.round(r.height), outsidePx: Object.fromEntries(Object.entries(over).filter(([, n]) => n > 1).map(([k, n]) => [k, Math.round(n)])) } });
      }
      return out;
    }, OVERLAY_SELECTOR);
  },
};
