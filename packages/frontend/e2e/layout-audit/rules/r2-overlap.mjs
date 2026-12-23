// R2 可點的東西互不重疊：兩個互不包含的可點元素，可見外框重疊面積 > 0（兩邊各 > 0.5px，免得吃進小數誤差）。
// 一般例外（沒有針對哪個元件）：上面那個的整個框都點得到（每個取樣點都打到它自己），且下面那個扣掉重疊之後剩下的可點範圍仍 ≥ 44×44，不報；
// 其餘照報（下面那個本來就小於 44 的，只要被蓋到就報）。被蓋到一部分的上層、或把下面蓋成小於 44 的，仍是問題。
export default {
  id: "R2", name: "可點的東西互相重疊", severity: 2,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      // Which one is drawn on top at the middle of the overlap, whether ALL of its box answers to it, and how much of the other is left.
      const wholeBoxHits = (el, r) => {
        const radius = parseFloat(A.style(el).borderTopLeftRadius) || 0, rounded = radius >= Math.min(r.width, r.height) * 0.4;
        const ix = rounded ? r.width * 0.3 : 1.5, iy = rounded ? r.height * 0.3 : 1.5;
        const xs = [r.left + ix, r.left + r.width / 2, r.right - ix], ys = [r.top + iy, r.top + r.height / 2, r.bottom - iy];
        // Edge midpoints too: a round + must also answer at its very top and bottom.
        const pts = xs.flatMap((x) => ys.map((y) => [x, y])).concat([[r.left + r.width / 2, r.top + 1.5], [r.left + r.width / 2, r.bottom - 1.5]]);
        return pts.every(([x, y]) => A.hits(el, document.elementFromPoint(x, y)));
      };
      const tolerated = (a, b, w, h) => {
        const cx = Math.max(a.r.left, b.r.left) + w / 2, cy = Math.max(a.r.top, b.r.top) + h / 2;
        const hit = document.elementFromPoint(cx, cy);
        const [top, under] = A.hits(a.el, hit) ? [a, b] : A.hits(b.el, hit) ? [b, a] : [null, null];
        if (!top || !wholeBoxHits(top.el, top.r)) return false;
        const uw = under.r.width, uh = under.r.height;
        // A band across the whole width (or height) leaves the other dimension whole; a corner leaves the larger of the two rectangles.
        const bandAcrossW = w >= uw - 0.5, bandAcrossH = h >= uh - 0.5;
        const left = bandAcrossW ? { w: uw, h: uh - h } : bandAcrossH ? { w: uw - w, h: uh } : (uw - w) * uh >= uw * (uh - h) ? { w: uw - w, h: uh } : { w: uw, h: uh - h };
        return left.w >= 44 && left.h >= 44;
      };
      const list = A.clickables().map((el) => ({ el, r: A.visibleRect(el) }));
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w <= 0.5 || h <= 0.5) continue;
        // A checkbox/radio and its own label overlap on purpose.
        if (A.hits(a.el, b.el) || A.hits(b.el, a.el)) continue;
        // Under a fixed bar only because the page is scrolled there: not an overlap in the layout.
        if (A.scrollsUnder(a.el, b.el) || A.scrollsUnder(b.el, a.el)) continue;
        // A text field with its own clear/reveal button drawn inside it overlaps by design.
        const field = (e) => e.matches('input, textarea, select');
        if ((field(a.el) && b.el.tagName === 'BUTTON' && a.el.parentElement === b.el.parentElement) || (field(b.el) && a.el.tagName === 'BUTTON' && a.el.parentElement === b.el.parentElement)) continue;
        // Both are the same control drawn twice (label+input pair, sr-only duplicate): skip when one is nearly invisible.
        if (A.style(a.el).opacity === '0' || A.style(b.el).opacity === '0') continue;
        if (tolerated(a, b, w, h)) continue;
        out.push({ ...A.describe(a.el), box: A.box(a.r), detail: { overlapsWith: A.selector(b.el) + ' "' + A.label(b.el) + '"', overlapPx: A.num(w) + '×' + A.num(h) } });
      }
      return out;
    });
  },
};
