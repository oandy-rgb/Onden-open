// R19 鍵盤焦點剛好一圈：在真的瀏覽器裡按 Tab 走過整個畫面，停到的每個元素都要有一圈、而且只有一圈。
// 一圈＝焦點讓這個元素或它外面幾層多出來的 outline 或 box-shadow（和聚焦前比）。那一圈得是 outline：box-shadow 做的環在高對比
// 模式（forced-colors）整個不見。只換邊框顏色不算圈。圈也要看得到：被外面的捲動框裁掉兩邊以上（只剩像分隔線的兩條）一樣算壞。
// 只有一套機制：`outline: var(--ac-focus-outline)`（styles/global.css）。

/** 停到超過這麼多次就停（虛擬清單之類的畫面沒有盡頭）。 */
const MAX_STOPS = 150;

/** 自己就是記號、一圈都不准畫的元素：整篇文字（游標）、白板的箭頭（React Flow 把那條線換成選取色）。 */
const OWN_MARK = ".cm-content, .obsidian-title-input, .quick-capture-textarea, .react-flow__edge";

export default {
  id: "R19", name: "鍵盤焦點不是剛好一圈", severity: 1,
  // 一個寬度就夠：焦點樣式不隨寬度變，而按 Tab 走一遍比量位置慢。
  when: (vp) => vp.id === "1440",
  async run(page) {
    await page.evaluate(() => {
      const ring = (el) => {
        const s = getComputedStyle(el);
        return {
          outline: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : "",
          shadow: s.boxShadow === "none" ? "" : s.boxShadow,
        };
      };
      // 走訪期間關掉過場：「減少動態」下它仍有 0.01 毫秒，剛聚焦時量到的可能是起點值（outline 3px、文字顏色）。
      const still = document.head.appendChild(Object.assign(document.createElement("style"), { id: "__audit_still", textContent: "*, *::before, *::after { transition: none !important; }" }));
      void still.offsetWidth;
      document.activeElement?.blur();
      window.__ringOf = ring;
      window.__atRest = new WeakMap([...document.querySelectorAll("body *")].map((el) => [el, ring(el)]));
      window.__visited = new Set();
      // 外框的哪幾邊被裁掉：裁切框＝視窗，加上每個 overflow 不是 visible 的祖先的內緣。元素本身比裁切框大的方向不算（捲著看是正常的）。
      window.__clippedSides = (el) => {
        const s = getComputedStyle(el), r = el.getBoundingClientRect();
        const out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth) / 2;
        const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        for (let p = el.parentElement, fixed = s.position === "fixed"; p && p !== document.body && !fixed; p = p.parentElement) {
          const ps = getComputedStyle(p);
          fixed = ps.position === "fixed";
          const box = p.getBoundingClientRect();
          if (ps.overflowX !== "visible") { clip.left = Math.max(clip.left, box.left + p.clientLeft); clip.right = Math.min(clip.right, box.left + p.clientLeft + p.clientWidth); }
          if (ps.overflowY !== "visible") { clip.top = Math.max(clip.top, box.top + p.clientTop); clip.bottom = Math.min(clip.bottom, box.top + p.clientTop + p.clientHeight); }
        }
        const sides = [];
        if (r.width <= clip.right - clip.left) {
          if (r.left - out < clip.left - 0.5) sides.push("左");
          if (r.right + out > clip.right + 0.5) sides.push("右");
        }
        if (r.height <= clip.bottom - clip.top) {
          if (r.top - out < clip.top - 0.5) sides.push("上");
          if (r.bottom + out > clip.bottom + 0.5) sides.push("下");
        }
        return sides;
      };
    });
    const out = [];
    let repeats = 0;
    for (let i = 0; i < MAX_STOPS && repeats < 3; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate((ownMark) => {
        const el = document.activeElement;
        if (!el || el === document.body) return { done: true };
        if (window.__visited.has(el)) return { again: true, editor: !!el.closest(".cm-content") };
        window.__visited.add(el);
        const rings = [];
        let ringed = null;
        for (let p = el, up = 0; p && p !== document.body && up < 4; p = p.parentElement, up++) {
          const now = window.__ringOf(p), rest = window.__atRest.get(p) ?? { outline: "", shadow: "" };
          for (const kind of ["outline", "shadow"]) if (now[kind] && now[kind] !== rest[kind]) {
            rings.push(`${kind}${up ? `（外面第 ${up} 層）` : ""}: ${now[kind]}`);
            if (kind === "outline") ringed = p;
          }
        }
        const editor = !!el.closest(".cm-content");
        const oneRing = rings.length === 1 && rings[0].startsWith("outline");
        const clipped = oneRing ? window.__clippedSides(ringed) : [];
        const ok = el.matches(ownMark) ? !rings.length : (oneRing && clipped.length < 2) || (!rings.length && editor);
        if (ok) return { editor };
        const box = el.getBoundingClientRect();
        return { editor, hit: { ...window.__audit.describe(el), detail: { rings: rings.length, drawn: rings, ...(clipped.length ? { clipped } : {}) }, box: { x: box.x, y: box.y, w: box.width, h: box.height } } };
      }, OWN_MARK);
      if (stop.done) break;
      // 連著三次停回看過的元素＝走完一圈了。
      repeats = stop.again ? repeats + 1 : 0;
      if (stop.hit) out.push({ selector: stop.hit.selector, text: stop.hit.text, detail: stop.hit.detail, box: stop.hit.box });
      // 編輯器裡 Tab 是縮排：先按 Escape，CodeMirror 就把下一個 Tab 交還給瀏覽器。
      if (stop.editor) await page.keyboard.press("Escape");
    }
    await page.evaluate(() => { document.activeElement?.blur(); document.getElementById("__audit_still")?.remove(); delete window.__atRest; delete window.__clippedSides; delete window.__visited; delete window.__ringOf; });
    return out;
  },
};
