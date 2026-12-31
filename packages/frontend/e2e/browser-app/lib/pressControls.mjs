// 畫面上的控制項：有哪些、算不算同一種、按下去有沒有反應。亂按（pressAnything.mjs）和它的自測（pressWalk.mjs）共用。

const CONTROLS = ".md-transclusion-body,button,[role=button],[role=tab],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=checkbox],[role=switch],a[href],input,textarea,select,summary,[contenteditable=true]";

/** 名稱裡會變的部分換成代稱，剩下的才是「這是哪一種按鈕」。
 *  `values`：這個工作區的筆記標題與標籤名。只換整段（前後是頭尾、空白或標點），「新增任務」不會因為有個標籤叫「任務」就變成別的。 */
export function kindName(name, values = []) {
  const edge = "\\s「」『』《》（）()：:、，,。·・#＃|／/…“”\"'\\-—";
  let text = name.replace(/qz\w+/g, "");
  for (const value of [...values].filter((v) => v && v.length > 1).sort((a, b) => b.length - a.length)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`(?<![^${edge}])${escaped}(?![^${edge}])`, "g"), "〈名〉");
  }
  return text
    .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}月\d{1,2}日/g, "〈日期〉")
    .replace(/(星期|週|周)[一二三四五六日天]/g, "週X")
    .replace(/剛剛|\d+\s*(秒|分鐘|小時|天)前/g, "〈時間〉")
    // 引號裡的是被操作的那一則（任務、空間…），清單列在標題和日期後面接的是摘要。
    .replace(/「[^「」]*」/g, "「〈名〉」")
    .replace(/(〈名〉 〈日期〉) .*$/s, "$1")
    .replace(/\d+/g, "N")
    .replace(/\s+/g, " ").trim().slice(0, 40);
}

/** 放進頁面（addInitScript）：數按下去之後畫面的變化。 */
export function watchChanges() {
  window.__changes = 0;
  // 晚載入的樣式（<head>）和 <html> 的 lang、class 不是按下去的回應。
  // 編輯器裡只是屬性變了也不算：按任何按鈕都會讓它失去焦點，跟著換 class 和 style。
  const mine = (m) => !document.head?.contains(m.target) && !(m.type === "attributes" && (m.target === document.documentElement || m.target.closest?.(".cm-editor")));
  const sign = (m) => `${m.type} ${m.target.nodeName} ${m.target.className ?? m.target.parentElement?.className ?? ""} ${m.attributeName ?? ""}`;
  window.__idle = new Set();
  new MutationObserver((list) => {
    for (const m of list.filter(mine)) {
      if (window.__pressing) { if (!window.__idle.has(sign(m))) window.__changes++; } else { window.__idle.add(sign(m)); window.__last = performance.now(); }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener("scroll", () => { window.__changes++; }, true);
}

/** 現在頁面上的控制項，各帶編號（用 `locate` 拿）。
 *  `open` 是最上層、按得到的；不是的話 `why` 說原因。`offscreen` 的要先捲過去才知道按不按得到。
 *  `name` 給「不按／可以沒反應」那幾份清單比對；`key` 是同類算一種的鍵：角色、代稱化的名稱、自己和上一層的樣式名、所在對話框。 */
export async function look(page, values = []) {
  const found = await page.evaluate((selector) => {
    for (const mark of ["data-press", "data-press-away"]) document.querySelectorAll(`[${mark}]`).forEach((e) => e.removeAttribute(mark));
    // 通用的、表示狀態的樣式名不分種類。
    const generic = /^(ui-pressable|ui-btn.*|ui-layer.*|ui-segment|tap-target|phone-.*|is-.*|has-.*|active|selected|current|open|expanded|collapsed|dragging|drag-over|.*--.*)$/;
    const shape = (e) => e && ([...e.classList].find((c) => !generic.test(c)) ?? "");
    const words = (e) => {
      const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) if (walker.currentNode.textContent.trim()) parts.push(walker.currentNode.textContent.trim());
      return parts;
    };
    const found = [];
    let n = 0;
    for (const e of document.querySelectorAll(selector)) {
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || getComputedStyle(e).visibility === "hidden") continue;
      const href = e.getAttribute("href");
      if (href && /^(https?:|mailto:)/.test(href) && !href.startsWith(location.origin)) continue;
      const offscreen = r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth;
      const disabled = e.disabled || e.getAttribute("aria-disabled") === "true";
      const top = offscreen ? null : document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2)));
      const embed = e.matches(".md-transclusion-body");
      const role = embed ? "embed" : e.matches(".embed-edit-text") ? "embed-text" : e.getAttribute("role") || (e.tagName === "INPUT" ? `input-${e.type}` : e.tagName.toLowerCase());
      const label = e.getAttribute("aria-label") || e.getAttribute("title") || (e.matches("input,textarea,[contenteditable=true]") ? e.getAttribute("placeholder") : null);
      const typed = e.matches("input,textarea,[contenteditable=true]");
      const text = embed ? "嵌入的內容" : label || (typed ? "" : e.textContent) || "";
      // 選項的後面常接摘要和時間，只認第一段。
      const spaced = embed ? "嵌入的內容" : label || (typed ? "" : role === "option" ? words(e)[0] : words(e).join(" ")) || "";
      let parent = e.parentElement;
      while (parent && !shape(parent)) parent = parent.parentElement;
      const dialog = e.closest("[role=dialog],[role=menu],.confirm-dialog");
      // 畫面外和停用的另外標：焦點移到它們身上算是有回應（pressOnce 只認 data-press）。
      e.setAttribute(offscreen || disabled ? "data-press-away" : "data-press", String(n));
      const open = !disabled && !!top && (e === top || e.contains(top));
      found.push({
        at: n++, role, spaced, open, offscreen: offscreen && !disabled,
        why: open ? null : disabled ? "停用" : "被蓋住",
        name: text.replace(/qz\d+/g, "").replace(/\d+/g, "N").replace(/\s+/g, " ").trim().slice(0, 24),
        shape: [e.dataset.tool || shape(e), shape(parent)].filter(Boolean).join("<"),
        dialog: dialog ? dialog.getAttribute("aria-label") ?? "對話框" : "",
        screen: e.closest("[role=dialog]")?.getAttribute("aria-label")?.replace(/[:：].*/, "") ?? (e.closest("[role=dialog],.confirm-dialog") ? "對話框" : new URLSearchParams(location.search).get("view") ?? "notes"),
        chosen: ["aria-selected", "aria-current", "aria-pressed", "aria-checked"].some((a) => !["false", null].includes(e.getAttribute(a))) || /(^|\s|-)(active|selected|current)(\s|$)/.test(e.className?.toString?.() ?? ""),
      });
    }
    return found;
  }, CONTROLS);
  return found.map(({ spaced, shape, dialog, ...c }) => ({ ...c, key: `${c.role}「${kindName(spaced, values)}」${shape}${dialog ? ` @${kindName(dialog, values)}` : ""}` }));
}

/** `look` 看到的那一顆。 */
export const locate = (page, control) => page.locator(`[data-press="${control.at}"],[data-press-away="${control.at}"]`);

/** 按一下，回報有沒有任何回應（畫面、網址、焦點、`events()` 數的瀏覽器事件）。
 *  `quiet`：按之前要先靜多久，不然通知淡出、存檔狀態換字會被當成回應。 */
export async function pressOnce(page, locator, { activate = () => locator.click({ timeout: 2_000 }), events = () => 0, settle = async () => {}, quiet = 1_000 } = {}) {
  // 先移上去讓提示框自己出現，之後數到的變化才是按下去造成的。
  await locator.hover({ timeout: 2_000 }).catch(() => {});
  await page.waitForTimeout(250);
  await settle();
  await page.evaluate(() => { window.__pressing = false; window.__idle = new Set(); window.__last = performance.now(); });
  await page.waitForFunction((ms) => performance.now() - window.__last > ms, quiet, { polling: 100, timeout: quiet + 3_000 }).catch(() => {});
  const before = await page.evaluate(() => { window.__changes = 0; window.__pressing = true; return { url: location.href, focus: document.activeElement?.outerHTML.slice(0, 200) }; });
  const counted = events();
  await activate();
  await page.waitForTimeout(500);
  // 有些按鈕要等瀏覽器或本機資料庫回話：還沒動靜就再等。
  await page.waitForFunction(() => window.__changes > 0, null, { timeout: 2_000 }).catch(() => {});
  const after = await page.evaluate(() => ({
    url: location.href, changes: window.__changes,
    focusElsewhere: !!document.activeElement && document.activeElement !== document.body && !document.activeElement.hasAttribute("data-press"),
    focus: document.activeElement?.outerHTML.slice(0, 200),
  })).catch(() => null);
  await page.evaluate(() => { window.__pressing = false; }).catch(() => {});
  return !after || after.changes > 0 || after.url !== before.url || (after.focusElsewhere && after.focus !== before.focus) || events() !== counted;
}

/** 這種控制項按了一定要有反應嗎。`mayDoNothing` 是名稱比對，`known` 是另外已知可以沒反應的。 */
export const shouldAnswer = (control, { mayDoNothing, known = false }) =>
  ["button", "tab", "menuitem", "summary"].includes(control.role) && !control.chosen && !known && !mayDoNothing.test(control.name);
