// R30 手機各頁同一個樣子（docs/agents/appearance-rules.md「手機最上面一排」）：每一頁都量同一份標準，所以各頁彼此一樣。
// 標準是那一條左右緣 --ac-phone-gutter 與分組標題 .phone-section-heading（components/phone/phonePage.css）：
// ① 頂排第一個字（或返回箭頭）與最後一個圖示停在那條線上（容許 1px）；② 內容的左緣不超出它，也不差一點點沒對上；
// ③ 分組標題的字體、字級、字重、顏色都是那一個；④ 會捲動的頁底部有共用的漸淡（.phone-page-fade）。
// 量「整張頁面」，打開筆記、白板、對話框與面板不在此列。
import { USER_TEXT } from "../userText.mjs";

/** 差這麼多以內是「沒對上」；更遠的是刻意縮排或置中。 */
const NEAR = 9;
/** 捲得到的比一列（44px）還少，就不算有清單被切掉。 */
const ROW = 44;

export default {
  id: "R30", name: "手機各頁不是同一個樣子", severity: 2,
  when: (vp) => !!vp.mobile,
  async run(page) {
    return page.evaluate(({ userText, near, ROW }) => {
      const A = window.__audit, out = [];
      if (document.body.classList.contains("onden-note-detail") || document.body.classList.contains("onden-board-fullscreen")) return out;
      if (document.querySelector("dialog[open], [role=dialog][aria-modal=true], .ui-popover")) return out;
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && A.style(el).visibility !== "hidden" && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
      const head = [...document.querySelectorAll(".phone-page-head")].find(shown);
      if (!head) return out; // R22 reports a page without a head.
      const report = (el, problem) => out.push({ ...A.describe(el), box: A.box(el.getBoundingClientRect()), detail: { problem } });
      const probe = document.body.appendChild(document.createElement("h3"));
      probe.className = "phone-section-heading";
      const type = (el) => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.fontWeight, s.color, s.textTransform].join(" "); };
      const standard = type(probe);
      probe.style.cssText = "position:absolute;padding:0;border:0;margin:0;width:var(--ac-phone-gutter)";
      const line = probe.getBoundingClientRect().width;
      probe.remove();
      const glyphs = (el) => { const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(); if (!n) return null; const range = document.createRange(); range.selectNodeContents(n); return range.getBoundingClientRect(); };

      // ① the head's two ends
      const first = head.querySelector(".phone-page-head__back svg, .phone-page-head__title, [role=tab]");
      const start = first && (first.tagName === "svg" ? first.getBoundingClientRect() : glyphs(first));
      if (start && Math.abs(start.left - line) > 1) report(first, `頂排第一個字在 ${A.num(start.left)}px，不是 ${line}px`);
      // A filled button is its own box; an icon button is its glyph.
      const last = [...head.querySelectorAll(".phone-page-head__tools button")].filter(shown).at(-1);
      if (last) {
        const mark = last.classList.contains("phone-page-head__primary") ? last : (last.querySelector("svg") ?? last);
        const right = innerWidth - mark.getBoundingClientRect().right;
        if (Math.abs(right - line) > 1) report(last, `頂排最後一個圖示離右緣 ${A.num(right)}px，不是 ${line}px`);
      }

      // ② the content's left edge: what is drawn furthest left (words, pictures, framed boxes; not full-width grounds)
      const root = document.querySelector(".workspace-grid") ?? document.body;
      const skip = `.phone-page-head, nav, [data-audit-ignore], .onden-empty-state, ${userText}`;
      let edge = null;
      const consider = (el, left) => { if (!edge || left < edge.left) edge = { el, left }; };
      for (const el of root.querySelectorAll("*")) {
        if (el.closest(skip) || !shown(el) || A.style(el).position === "fixed") continue;
        const box = el.getBoundingClientRect();
        for (const node of el.childNodes) {
          if (node.nodeType !== 3 || !node.textContent.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          if (r.width && r.left >= 0 && getComputedStyle(el).textAlign !== "center") consider(el, r.left);
        }
        const s = getComputedStyle(el);
        const framed = parseFloat(s.borderLeftWidth) > 0 && !/, 0\)$|^transparent$/.test(s.borderLeftColor);
        if (framed && box.width < innerWidth * 0.95 && box.left >= 0 && box.height > 8) consider(el, box.left);
      }
      if (edge && (edge.left < line - 1 || (edge.left > line + 1 && edge.left < line + near))) report(edge.el, `內容左緣在 ${A.num(edge.left)}px，頂排在 ${line}px`);

      // ③ group headings, however they are spelled
      for (const el of root.querySelectorAll(".phone-section-heading, h2, h3, [role=heading]")) {
        if (!shown(el) || el.closest(`${skip}, .ui-sheet-header`)) continue; // a panel's own name is no group in the page
        // Measured by its first words (a name may be a button inside it; a count after it is a smaller part).
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode();
        const words = text?.parentElement ?? el;
        if (type(words) !== standard) report(el, `分組標題的寫法不一樣：${type(words)}（共用的是 ${standard}）`);
      }

      // ④ the fade under whatever scrolls
      const scrollers = [document.scrollingElement, ...root.querySelectorAll("*")].filter((el) =>
        el.scrollHeight - el.clientHeight > ROW && el.clientHeight > innerHeight / 2 && (el === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(el).overflowY)));
      for (const scroller of scrollers) {
        const faded = [...(scroller === document.scrollingElement ? document : scroller.parentElement).querySelectorAll(".phone-page-fade")].some((el) => el.getBoundingClientRect().height > 0 && getComputedStyle(el, "::after").backgroundImage.includes("gradient"));
        if (!faded) report(scroller === document.scrollingElement ? root : scroller, "會捲動的頁，底部沒有共用的漸淡（.phone-page-fade）");
      }
      return out;
    }, { userText: USER_TEXT, near: NEAR, ROW });
  },
};
