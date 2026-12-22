// R11（提案裡叫 R-pane）窗格裡的筆記內文沒有橫向溢出，窗格的尺寸等級與它自己的寬度一致。
// 窗格＝帶 data-pane-size 的元素（左邊的筆記工作區 .overview-workspace、並排的右窗格 .split-pane；單窗格就只有一個）。
// 並排任務頁用自己的 .tasks-page 容器，第一側沒有 data-pane-size。
//   ① 文字行不超出窗格右緣、窗格本身不橫向捲動（程式碼區塊、表格、長連結在自己的區塊裡捲，不算）。
//   ② data-pane-size 要等於這個盒子量出來的等級：視窗 ≤900 是 phone，否則內容寬 ≤900 是 narrow、其餘 wide。
//      與樣式表的 `@container pane (max-width: 900px)` 同一個數字，兩邊對不上（等級說 wide、盒子只有 600）就報。
export default {
  id: "R11", name: "並排筆記或週曆被切掉或要橫向捲動", severity: 1,
  when: (vp) => !vp.mobile,
  async run(page, { screen, checkWeek = screen?.id === "split-tasks-equal" } = {}) {
    return page.evaluate(({ checkWeek, checkNote }) => {
      const out = [];
      for (const pane of document.querySelectorAll("[data-pane-size]")) {
        const doc = pane.querySelector(".note-document");
        if (!doc) continue;
        const box = pane.getBoundingClientRect();
        if (box.width <= 0) continue;
        const clipped = [];
        const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent.trim() || n.parentElement.closest("pre, table, .cm-gutters, a[href^='http'], .cm-url")) continue;
          const range = document.createRange(); range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.width > 0 && r.right > box.right + 1) clipped.push(Math.round(r.right - box.right));
        }
        const sideways = pane.scrollWidth > pane.clientWidth + 1;
        const style = getComputedStyle(pane);
        const content = pane.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const expected = window.innerWidth <= 900 ? "phone" : content <= 900 ? "narrow" : "wide";
        const wrongClass = pane.dataset.paneSize !== expected;
        if (clipped.length || sideways || wrongClass) {
          out.push({ selector: pane.className.split(" ")[0], text: "", detail: { paneWidth: Math.round(box.width), clippedLines: clipped.length, widestOverflow: Math.max(0, ...clipped) + "px", sideways, ...(wrongClass ? { sizeClass: pane.dataset.paneSize, expectedSizeClass: expected } : {}) }, box: { x: box.x, y: box.y, w: box.width, h: box.height } });
        }
      }
      // A sibling can cover the toolbar without changing any bounding boxes.
      // Limit hit testing to the note pair, where no menu or dialog is open.
      const audit = window.__audit;
      if (checkNote) {
        for (const button of document.querySelectorAll("[data-pane-id] .view-strip-end button:enabled")) {
          if (!audit.isShown(button)) continue;
          const r = button.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (!audit.hits(button, hit)) {
            out.push({ ...audit.describe(button), box: audit.box(r),
              detail: { pane: button.closest("[data-pane-id]").dataset.paneId, coveredBy: hit && audit.selector(hit) } });
          }
        }
      }
      // Both sides must show the complete week and its controls, even when
      // a nested scroller could hide the last day without widening the page.
      if (!checkWeek) return out;
      for (const side of ["A", "B"]) {
        const selector = `[data-pane-id=${side}] .tasks-page`;
        const tasks = document.querySelector(selector);
        if (!tasks) throw new Error(`找不到窗格 ${side} 的任務頁`);
        const host = tasks.closest("[data-pane-id]");
        const box = host.getBoundingClientRect();
        const clipped = [];
        for (const el of tasks.querySelectorAll(".cal-head button, .cal-create, .cal-title, .tg-day-name")) {
          const r = el.getBoundingClientRect();
          const visible = audit.visibleRect(el);
          if (!audit.isShown(el) || !visible || visible.width + 1 < r.width || visible.height + 1 < r.height
            || r.left < box.left - 1 || r.right > box.right + 1) {
            clipped.push(audit.label(el));
          }
        }
        const days = tasks.querySelectorAll(".tg-day-name").length;
        const views = tasks.querySelectorAll(".cal-views [role=radio]").length;
        const add = !!tasks.querySelector(tasks.querySelector(".cal-wide:not(.cal-compact)") ? ".cal-create" : ".cal-add");
        const sideways = [tasks, ...tasks.querySelectorAll(".tg")].some(el => el.scrollWidth > el.clientWidth + 1);
        if (clipped.length || sideways || days !== 7 || views !== 4 || !add) {
          out.push({ selector, text: "", box: audit.box(box),
            detail: { days, views, add, sideways, clipped } });
        }
      }
      return out;
    }, { checkWeek, checkNote: screen?.id === "split-note-equal" });
  },
};
