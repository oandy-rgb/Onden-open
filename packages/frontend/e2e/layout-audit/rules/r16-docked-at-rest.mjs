// R16 貼在「自己會捲的面」底部的控制項，剛打開（什麼都沒捲）就要看得到、點得到。
// 面（surface）＝一個祖先，裡面有一塊自己捲動的區域（頁面簿、清單、對話串…），控制項在那塊區域下方、貼著面的底緣（工具列、輸入列）。
// 這樣的面是照螢幕大小排的：內容在裡面捲，不是靠整頁捲。如果面的底緣在視窗外或被底部固定層蓋住，使用者得先把整頁捲下去才碰得到工具列，
// 而整頁捲動與裡面的捲動會互相搶。所以：控制項的中心必須在視窗內，而且 elementFromPoint 打到的是它自己。
// 例外：控制項本身就在某個會捲的祖先裡（捲那個祖先就碰得到，面自己說它會捲）；固定層裡的控制項（它們自己就是那一層）。
// 不是 PDF 專用：任何「內容捲動區＋底部工具列」的面都適用（PDF、手寫、對話面板、清單加輸入列…）。
export default {
  id: "R16", name: "底部工具列剛打開就被切掉或蓋住", severity: 1,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      const scrollsY = (e) => { const s = A.style(e); return (s.overflowY === 'auto' || s.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 1; };
      // A toolbar that scrolls sideways keeps some tools out of sight until it is swiped: that is a scroller too.
      const scrolls = (e) => scrollsY(e) || ((A.style(e).overflowX === 'auto' || A.style(e).overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1);
      const inner = [...A.scopeRoot().querySelectorAll('*')].filter((e) => A.visible(e) && scrollsY(e) && e.getBoundingClientRect().height >= 80 && !e.closest('.cm-editor, svg, canvas'));
      // Not A.clickables(): that keeps only what is inside the window, and a toolbar below the window is exactly what this rule is after.
      const controls = [...A.scopeRoot().querySelectorAll(A.CLICKABLE)].filter((e) => !e.disabled && A.isShown(e) && !e.closest('[data-audit-ignore]') && A.style(e).pointerEvents !== 'none' && e.getBoundingClientRect().height > 0);
      for (const el of controls) {
        if (A.pinned(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue;
        let reachY = false, reachX = false;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { if (scrollsY(p)) reachY = true; if (scrolls(p) && !scrollsY(p)) reachX = true; }
        if (reachY) continue;
        let surface = null;
        for (let p = el.parentElement, hops = 0; p && p !== document.body && hops < 8 && !surface; p = p.parentElement, hops++) {
          const pr = p.getBoundingClientRect();
          if (pr.bottom - r.bottom > 24) continue; // not at the bottom edge of this ancestor
          if (inner.some((d) => !d.contains(el) && !el.contains(d) && p.contains(d) && d.getBoundingClientRect().bottom <= r.top + 2)) surface = p;
        }
        if (!surface) continue;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        // Sideways: a tool that is off to the right of a toolbar that scrolls sideways is not hidden, it is a swipe away.
        const inWindow = r.bottom <= innerHeight + 1 && r.top >= -1 && (reachX || (r.right <= innerWidth + 1 && r.left >= -1));
        if (reachX && inWindow) {
          // The horizontal scrollport can end before the viewport (reserved side buttons).
          let outside = false;
          for (let p = el.parentElement; p && p !== surface; p = p.parentElement) {
            if (!scrolls(p)) continue;
            const box = p.getBoundingClientRect();
            if (cx < box.left || cx >= box.right) outside = true;
          }
          if (outside) continue;
        }
        const hit = inWindow ? document.elementFromPoint(cx, cy) : null;
        if (inWindow && A.hits(el, hit)) continue;
        // Covered by something inside the same surface (a pinned group over a sideways-scrolling toolbar): swiping reveals it.
        if (inWindow && reachX && hit && surface.contains(hit)) continue;
        out.push({ ...A.describe(el), box: A.box(r), detail: { surface: A.selector(surface), problem: inWindow ? '被別的東西蓋住：' + (hit ? A.selector(hit) : '?') : '在視窗外（下緣 ' + A.num(r.bottom) + '，視窗高 ' + innerHeight + '）' } });
      }
      return out;
    });
  },
};
