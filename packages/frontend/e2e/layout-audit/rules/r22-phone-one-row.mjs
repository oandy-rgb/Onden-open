// R22 手機主要畫面最上面只有一排（擁有者 2026-12-29，docs/agents/appearance-rules.md「手機最上面一排」）：
// 排是頁面的 .phone-page-head（沒有 app 頂欄）、只有一個、貼在視窗上緣；頁名不再出現第二次；第一個字在左邊 16px（筆記清單 24px），
// 分頁之間一樣遠；
// 捲到最底，那一排還在視窗上緣；強調色的實心按鈕最多一個（底部列的「＋」不算）。打開一篇筆記的那一排、對話框與面板不在此列。
export default {
  id: "R22", name: "手機最上面不是只有一排", severity: 2,
  when: (vp) => !!vp.mobile,
  async run(page) {
    return page.evaluate(() => {
      const A = window.__audit, out = [];
      if (document.body.classList.contains("onden-note-detail") || document.body.classList.contains("onden-board-fullscreen")) return out;
      if (document.querySelector("dialog[open], [role=dialog][aria-modal=true], .ui-popover")) return out;
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && A.style(el).visibility !== "hidden" && r.bottom > 0 && r.top < innerHeight; };
      const report = (el, problem) => out.push({ ...A.describe(el), box: A.box(el.getBoundingClientRect()), detail: { problem } });
      for (const bar of [...document.querySelectorAll(".app-topbar")].filter(shown)) report(bar, "手機上還有 app 頂欄");
      const heads = [...document.querySelectorAll(".phone-page-head")].filter(shown);
      if (!heads.length) {
        const main = document.querySelector(".workspace-grid");
        if (main) report(main, "這一頁沒有自己的頂排（.phone-page-head）");
        return out;
      }
      for (const extra of heads.slice(1)) report(extra, "第二個頂排");
      const head = heads[0];
      if (Math.abs(head.getBoundingClientRect().top) > 1) report(head, "頂排不在視窗上緣");
      else {
        // Everything that scrolls around the head, to its end and back.
        const scrollers = [document.scrollingElement];
        for (let el = head.parentElement; el; el = el.parentElement) scrollers.push(el);
        const before = scrollers.map((el) => el.scrollTop);
        for (const el of scrollers) el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
        const top = head.getBoundingClientRect().top;
        scrollers.forEach((el, i) => el.scrollTo({ top: before[i], behavior: "instant" }));
        if (Math.abs(top) > 1) report(head, `捲到最底，頂排跑到 ${A.num(top)}px`);
      }
      const title = head.querySelector(".phone-page-head__title");
      if (title) {
        const name = title.textContent.trim();
        for (const h of [...document.querySelectorAll("h1, h2")].filter((el) => el !== title && shown(el) && el.textContent.trim() === name)) report(h, `頁名「${name}」出現第二次`);
      }
      const first = head.querySelector(".phone-page-head__title, [role=tab]");
      const text = first && document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode();
      if (text) {
        const range = document.createRange();
        range.selectNodeContents(text);
        const left = range.getBoundingClientRect().left;
        const edge = head.closest(".obsidian-sidebar") ? 24 : 16;
        if (Math.abs(left - edge) > 1) report(first, `第一個字在 ${A.num(left)}px，不是 ${edge}px`);
      }
      // The names of the row stand equally far apart, whatever their length.
      const names = [...head.querySelectorAll("[role=tab]")].map((tab) => { const range = document.createRange(); range.selectNodeContents(tab); return range.getBoundingClientRect(); });
      const gaps = names.slice(1).map((r, i) => r.left - names[i].right);
      if (gaps.length > 1 && Math.max(...gaps) - Math.min(...gaps) > 1) report(first, `分頁之間的距離不一樣：${gaps.map((g) => A.num(g)).join("、")}px`);
      // The accent as this screen paints it.
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.background = "var(--ac-accent)";
      const accent = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const filled = [...document.querySelectorAll("button, a")].filter((el) => shown(el) && !el.closest(".mobile-bottom-nav")
        && el.getBoundingClientRect().height >= 32 && accent !== "rgba(0, 0, 0, 0)" && A.style(el).backgroundColor === accent && el.textContent.trim().length + el.querySelectorAll("svg").length > 0);
      // Round day markers of a calendar are a choice shown, not an action.
      const actions = filled.filter((el) => !el.closest("[role=grid], table, [role=radiogroup], [role=tablist]") && !el.hasAttribute("aria-pressed") && !el.hasAttribute("aria-current"));
      for (const extra of actions.slice(1)) report(extra, "第二個強調色實心按鈕");
      return out;
    });
  },
};
