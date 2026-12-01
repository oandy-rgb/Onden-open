// R11（提案裡叫 R-pane）窗格裡的筆記內文沒有橫向溢出，窗格的尺寸等級與它自己的寬度一致。
// 窗格＝帶 data-pane-size 的元素（左邊的筆記工作區 .overview-workspace、並排的右窗格 .split-pane；單窗格就只有一個）。
// 這一步只看筆記頁（窗格裡有 .note-document）；其他畫面（功能頁、白板）隨第 4 步各組加進來。
//   ① 文字行不超出窗格右緣、窗格本身不橫向捲動（程式碼區塊、表格、長連結在自己的區塊裡捲，不算）。
//   ② data-pane-size 要等於這個盒子量出來的等級：視窗 ≤900 是 phone，否則內容寬 ≤900 是 narrow、其餘 wide。
//      與樣式表的 `@container pane (max-width: 900px)` 同一個數字，兩邊對不上（等級說 wide、盒子只有 600）就報。
export default {
  id: "R11", name: "並排窗格的文字被切掉或要橫向捲動", severity: 1,
  when: (vp) => !vp.mobile,
  async run(page) {
    return page.evaluate(() => {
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
      return out;
    });
  },
};
