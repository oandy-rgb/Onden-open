// R8 同層對齊：role=tree／list／listbox／menu／grid 與 ul／ol 裡，同一層級的項目文字起點 x 不一致（> 1px）。
// grid 看的是同一欄的格子左緣與同一列的格子上緣（抓月曆格子歪掉）。
// 沒有清單 role 的面板也看：同一個對話框／選單裡上下排、圖示位置差不到一個縮排（中心 ≤ 8px）的「圖示＋文字」列，文字起點或圖示大小不同就報。
export default {
  id: "R8", name: "同層項目沒有對齊", severity: 3,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      const root = A.scopeRoot();
      const textLeft = (el) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          if (!n.textContent.trim()) continue;
          // 字包在行內標示（搜尋命中的 mark、標籤小框）裡時，看得到的起點是那個框，不是它內距後面的字。
          let box = n.parentElement;
          while (box !== el && box.parentElement !== el && A.style(box.parentElement).display === 'inline') box = box.parentElement;
          const rg = document.createRange(); rg.selectNodeContents(n);
          const rs = [...(box !== el && A.style(box).display === 'inline' ? box : rg).getClientRects()].filter((r) => r.width > 0);
          if (rs.length) return Math.min(...rs.map((r) => r.left));
        }
        return null;
      };
      const levelOf = (el, container) => { const a = el.getAttribute('aria-level'); if (a) return 'L' + a; let d = 0; for (let p = el; p && p !== container; p = p.parentElement) d++; return 'D' + d; };
      const containers = [...root.querySelectorAll('[role=tree], [role=list], [role=listbox], [role=menu], [role=grid], [role=table], ul, ol')].filter((c) => A.visible(c) && !c.closest('.cm-editor, .markdown, .prose, [data-audit-ignore]'));
      for (const c of containers) {
        const role = c.getAttribute('role');
        if (role === 'grid' || role === 'table') {
          const rows = [...c.querySelectorAll('[role=row]')].filter(A.visible);
          const cols = new Map(), tops = [];
          rows.forEach((row, ri) => {
            const cells = [...row.querySelectorAll('[role=gridcell], [role=cell], [role=columnheader]')].filter(A.visible);
            cells.forEach((cell, ci) => { const r = cell.getBoundingClientRect(); (cols.get(ci) ?? cols.set(ci, []).get(ci)).push({ cell, left: r.left + r.width / 2, w: r.width }); });
            if (cells.length > 1) { const ts = cells.map((x) => x.getBoundingClientRect().top); const spread = Math.max(...ts) - Math.min(...ts); if (spread > 1) tops.push({ row, spread }); }
          });
          for (const [ci, arr] of cols) {
            if (arr.length < 3) continue;
            const spread = Math.max(...arr.map((a) => a.left)) - Math.min(...arr.map((a) => a.left));
            if (spread > 1) out.push({ ...A.describe(c), box: A.box(c.getBoundingClientRect()), detail: { problem: '第 ' + (ci + 1) + ' 欄的格子中心線不一致', spread: A.num(spread) + 'px', cells: arr.length } });
          }
          for (const t of tops.slice(0, 3)) out.push({ ...A.describe(t.row), box: A.box(t.row.getBoundingClientRect()), detail: { problem: '同一列的格子上緣不一致', spread: A.num(t.spread) + 'px' } });
          continue;
        }
        const items = [...c.children].filter((k) => A.visible(k));
        const treeItems = role === 'tree' ? [...c.querySelectorAll('[role=treeitem]')].filter(A.visible) : items;
        const groups = new Map();
        for (const it of treeItems) {
          const x = textLeft(it); if (x === null) continue;
          const lvl = levelOf(it, c); (groups.get(lvl) ?? groups.set(lvl, []).get(lvl)).push({ it, x });
        }
        for (const [lvl, arr] of groups) {
          if (arr.length < 3) continue;
          const counts = new Map(); for (const a of arr) { const k = Math.round(a.x); counts.set(k, (counts.get(k) || 0) + 1); }
          const mode = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
          const off = arr.filter((a) => Math.abs(a.x - mode) > 1);
          if (!off.length || off.length > arr.length / 2) continue;
          const worst = off.sort((a, b) => Math.abs(b.x - mode) - Math.abs(a.x - mode))[0];
          out.push({ ...A.describe(worst.it), box: A.box(worst.it.getBoundingClientRect()), detail: { problem: '同層文字起點與多數項目不同', level: lvl, usualX: mode, thisX: A.num(worst.x), offBy: A.num(Math.abs(worst.x - mode)) + 'px', itemsOff: off.length + '/' + arr.length, container: A.selector(c) } });
        }
      }
      // 「圖示＋文字」列：橫向 flex／grid，第一個子元素不含字（圖示，或狀態圓點），後面接字。
      const iconRow = (el) => {
        const s = A.style(el), first = el.firstElementChild;
        if (!first || !/flex|grid/.test(s.display) || s.flexDirection.startsWith('column')) return null;
        if (first.textContent.trim()) return null;
        const icon = first.matches('svg, img') ? first : first.querySelector('svg, img');
        const mark = (icon ?? first).getBoundingClientRect(), box = el.getBoundingClientRect(), x = textLeft(el);
        // 圖示多半是 aria-hidden，A.visible 會當它不存在：這裡只要它佔位置。
        if (x === null || !mark.width || mark.width > 32 || mark.height > 32 || box.height > 72 || x < mark.right) return null;
        return { el, box, x, center: mark.left + mark.width / 2, size: icon ? mark.width : null };
      };
      const PANEL = 'dialog, [role=dialog], [aria-modal=true], [role=menu], .ui-menu--sheet';
      const panels = new Map();
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const panel = el.closest(PANEL);
        if (!panel || el.closest('.cm-editor, .markdown, .prose, [data-audit-ignore], [role=tree], [role=grid]') || !A.visible(el)) continue;
        const row = iconRow(el);
        if (row) (panels.get(panel) ?? panels.set(panel, []).get(panel)).push(row);
      }
      for (const [panel, rows] of panels) {
        // 一列裡面的列只算外層；左右並排的（分段按鈕、格子）不是「上下排」。
        const outer = rows.filter((r) => !rows.some((o) => o !== r && o.el.contains(r.el)));
        const stacked = outer.filter((r) => !outer.some((o) => o !== r && o.box.top < r.box.bottom - 1 && r.box.top < o.box.bottom - 1));
        stacked.sort((a, b) => a.box.top - b.box.top);
        const columns = [];
        for (const row of stacked) {
          // 同一欄：圖示中心差不到一個縮排（刻意縮排的子項目自成一欄），而且排在那一欄最後一列的下面。
          const col = columns.find((c) => Math.abs(c[0].center - row.center) <= 8 && row.box.top >= c[c.length - 1].box.bottom - 1);
          if (col) col.push(row); else columns.push([row]);
        }
        for (const col of columns) {
          if (col.length < 2) continue;
          for (const [key, problem] of [['x', '上下排的列文字起點不同'], ['size', '上下排的列圖示大小不同']]) {
            const measured = col.filter((r) => r[key] !== null);
            // 比多數；一樣多就比最上面的。
            const near = (v) => measured.filter((r) => Math.abs(r[key] - v) <= 1).length;
            const usual = measured.reduce((best, r) => (near(r[key]) > near(best) ? r[key] : best), measured[0]?.[key]);
            const off = measured.filter((r) => Math.abs(r[key] - usual) > 1);
            if (!off.length) continue;
            out.push({ ...A.describe(off[0].el), box: A.box(off[0].box), detail: { problem, usual: A.num(usual), thisRow: A.num(off[0][key]), rowsOff: off.length + '/' + measured.length, container: A.selector(panel) } });
          }
        }
      }
      return out;
    });
  },
};
