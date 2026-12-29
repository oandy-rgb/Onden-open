// R15 可點的東西被祖先切掉：button／連結／輸入框等的外框，被一個裁切的祖先（overflow 不是 visible）切掉超過 1px。
// 例外：那一個方向上祖先是可捲的（auto／scroll），而且控制項沒有比祖先的可視範圍大——捲一下就看得完整。
//       白板（.react-flow）的畫面是拖著看的，卡片超出邊緣不算。
// R1 與 R7 都只看「被裁切後還看得到的部分」，所以這一類（PDF 筆記工具列下緣被宿主切掉 10px）它們看不到。
export default {
  id: "R15", name: "可點的東西被祖先切掉", severity: 1,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      for (const el of A.clickables()) {
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue; // sr-only style boxes
        // Once an inner ancestor scrolls on an axis the control is reachable on that axis: where it sits against the OUTER clippers
        // is not meaningful (scrolling moves it), so those are judged on the other axis only.
        let reachX = false, reachY = false;
        for (const c of A.clippers(el)) {
          const s = A.style(c), cr = c.getBoundingClientRect();
          // The rects are in screen pixels, client* in the box's own: a zoomed board card is measured at its zoom.
          // offset* is rounded: under 1px apart is that rounding, not a zoom.
          const scale = (shown, own) => (own && Math.abs(shown - own) >= 1 ? shown / own : 1);
          const zx = scale(cr.width, c.offsetWidth), zy = scale(cr.height, c.offsetHeight);
          const width = c.clientWidth * zx, height = c.clientHeight * zy;
          const left = cr.left + c.clientLeft * zx, top = cr.top + c.clientTop * zy, right = left + width, bottom = top + height;
          // A board is a surface the person pans: a card that runs past its edge is brought in by dragging the board.
          if (c.matches('.react-flow')) break;
          const scrollsX = reachX || ((s.overflowX === 'auto' || s.overflowX === 'scroll') && r.width <= width + 1);
          const scrollsY = reachY || ((s.overflowY === 'auto' || s.overflowY === 'scroll') && r.height <= height + 1);
          reachX = scrollsX; reachY = scrollsY;
          const cut = { left: scrollsX ? 0 : Math.max(0, left - r.left), right: scrollsX ? 0 : Math.max(0, r.right - right), top: scrollsY ? 0 : Math.max(0, top - r.top), bottom: scrollsY ? 0 : Math.max(0, r.bottom - bottom) };
          const worst = Math.max(...Object.values(cut));
          if (worst <= 1) continue;
          out.push({ ...A.describe(el), box: A.box(r), detail: { cutBy: A.selector(c), overflow: s.overflowX + '/' + s.overflowY, cutPx: Object.fromEntries(Object.entries(cut).filter(([, v]) => v > 1).map(([k, v]) => [k, A.num(v)])) } });
          break;
        }
      }
      return out;
    });
  },
};
