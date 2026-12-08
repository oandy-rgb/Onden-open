// R14 說好對齊基準線的一行字，字其實不在同一條線上：align-items（或子項的 align-self）是 baseline 的 flex 列，
// 同一行裡、同字級同字型的各個子項，第一段字的下緣相差 > 0.5px。抓的是「圖示開頭的 inline-flex 按鈕放進對齊基準線的列」：
// flex 盒子拿第一個子項當基準線，圖示沒有基準線就用它的下緣，整顆按鈕連字一起被抬高（筆記標題下灰字行的「＋ 標籤」）。
export default {
  id: "R14", name: "同一行的字不在同一條基準線上", severity: 3,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      const root = A.scopeRoot();
      // The first non-blank text inside `el`: its box (first line) and the font it is drawn in.
      const firstText = (el) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          if (!n.textContent.trim() || !n.parentElement || !A.visible(n.parentElement)) continue;
          const rg = document.createRange(); rg.selectNodeContents(n);
          const r = [...rg.getClientRects()].find((x) => x.width > 0 && x.height > 0);
          if (!r) continue;
          const s = getComputedStyle(n.parentElement);
          return { r, font: s.fontSize + ' ' + s.fontFamily, node: n };
        }
        return null;
      };
      const rows = [...root.querySelectorAll('*')].filter((el) => {
        const s = getComputedStyle(el);
        if (!/flex/.test(s.display) || !/^row/.test(s.flexDirection)) return false;
        if (el.closest('.cm-editor, .react-flow, [data-audit-ignore]')) return false;
        return A.visible(el) && (s.alignItems.includes('baseline') || [...el.children].some((k) => getComputedStyle(k).alignSelf.includes('baseline')));
      });
      for (const row of rows) {
        const rowAlign = getComputedStyle(row).alignItems;
        const items = [...row.children].filter((k) => {
          const a = getComputedStyle(k).alignSelf;
          return A.visible(k) && (a.includes('baseline') || (a === 'auto' && rowAlign.includes('baseline')));
        }).map((k) => ({ k, t: firstText(k) })).filter((x) => x.t);
        // An icon that leads its words must sit on their line: an svg that is display:block inside an inline button
        // breaks onto a line of its own above the words (🔒 over 只有我).
        for (const x of items) {
          // Only an icon that comes before the words (a ＋ after the tags may wrap to the next row on its own).
          const icon = [...x.k.querySelectorAll('svg')].find((svg) => A.visible(svg) && (svg.compareDocumentPosition(x.t.node) & Node.DOCUMENT_POSITION_FOLLOWING));
          if (!icon) continue;
          const ib = icon.getBoundingClientRect(), mid = (ib.top + ib.bottom) / 2;
          if (mid < x.t.r.top || mid > x.t.r.bottom) out.push({ ...A.describe(x.k), box: A.box(x.k.getBoundingClientRect()), detail: { problem: '圖示不在字的那一行', iconMiddle: A.num(mid), textTop: A.num(x.t.r.top), textBottom: A.num(x.t.r.bottom) } });
        }
        // One flex line at a time: items whose text tops are within half a line of each other; one font at a time.
        const groups = new Map();
        for (const x of items) {
          const line = Math.round(x.t.r.top / Math.max(8, x.t.r.height / 2));
          const key = line + '|' + x.t.font;
          (groups.get(key) ?? groups.set(key, []).get(key)).push(x);
        }
        for (const arr of groups.values()) {
          if (arr.length < 2) continue;
          const bottoms = arr.map((x) => x.t.r.bottom);
          const spread = Math.max(...bottoms) - Math.min(...bottoms);
          if (spread <= 0.5) continue;
          const counts = new Map(); for (const b of bottoms) { const key = Math.round(b * 2) / 2; counts.set(key, (counts.get(key) || 0) + 1); }
          const usual = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
          const worst = arr.slice().sort((a, b) => Math.abs(b.t.r.bottom - usual) - Math.abs(a.t.r.bottom - usual))[0];
          out.push({ ...A.describe(worst.k), box: A.box(worst.k.getBoundingClientRect()), detail: { problem: '字的下緣與同一行其他字不同', offBy: A.num(Math.abs(worst.t.r.bottom - usual)) + 'px', row: A.selector(row), items: arr.length } });
        }
      }
      return out;
    });
  },
};
