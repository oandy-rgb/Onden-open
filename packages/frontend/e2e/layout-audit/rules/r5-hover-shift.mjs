// R5 滑鼠移過去版面不位移（只在桌面寬度）：對畫面上每個可點元素 hover，比較 hover 前後所有可見元素的外框；
// 任何元素移動或大小改變 > 0.5px 就報。hover 時本身變色、出現浮出提示（新出現／絕對定位且原本不存在）不算。
import { saveState, waitSaved } from "../env.mjs";

const MAX_TARGETS = 30;
const SAVE_RETAKES = 3;
// Hovering is the same at every desktop width; running it at three of them keeps the audit short.
const WIDTHS = new Set(["1280", "1100", "1920"]);
/** Bring the page to rest before a reference is taken: pointer at the neutral position, latest write saved, layout unchanged
 *  for 400 ms (a late font or lazy panel must settle first, and the status words follow the save a moment later). */
async function settle(page) {
  await page.mouse.move(1, 1);
  if (await saveState(page)) await waitSaved(page, 10_000).catch(() => {}); // still saving: measured as it is
  await page.evaluate(async () => { await document.fonts.ready; delete window.__audit.lastLayout; });
  await page.waitForFunction(() => {
    const A = window.__audit;
    const boxes = [...document.body.querySelectorAll("*")].filter(el => A.isShown(el)).map(el => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    });
    const signature = JSON.stringify(boxes);
    if (A.lastLayout !== signature) {
      A.lastLayout = signature;
      A.stableSince = performance.now();
      return false;
    }
    return performance.now() - A.stableSince >= 400;
  }, undefined, { polling: 100, timeout: 5000 })
    .catch(() => {}); // a screen that never stands still (a spinner) is measured as it is
}

const saveStamp = async (page) => { const s = await saveState(page); return s ? `${s.unsaved} ${s.lastSavedAt}` : ""; };

/** Record every visible box, the reference hovers are compared with; returns the save stamp it was taken at. */
async function reference(page) {
  const stamp = await saveStamp(page);
  await page.evaluate(() => {
    const A = window.__audit;
    window.__auditBefore = new Map();
    for (const el of document.body.querySelectorAll('*')) {
      if (!A.isShown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) window.__auditBefore.set(el, { x: r.left, y: r.top, w: r.width, h: r.height });
    }
  });
  return stamp;
}

/** Hover target `i` from the neutral position and say which boxes differ from the reference; null when the target is gone. */
async function hover(page, i) {
  const at = await page.evaluate((i) => {
    const el = window.__auditTargets[i];
    if (!el.isConnected) return null;
    const r = window.__audit.visibleRect(el);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, i);
  if (!at) return null;
  await page.mouse.move(1, 1);
  await page.waitForTimeout(30);
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(90);
  return await page.evaluate((i) => {
    const A = window.__audit, hovered = window.__auditTargets[i];
    if (!hovered.isConnected) return null;
    const found = [];
    for (const [el, b] of window.__auditBefore) {
      if (!el.isConnected || hovered.contains(el) && el !== hovered) continue;
      if (el.contains(hovered) && el !== hovered) continue; // an ancestor follows its child; the child is reported
      const r = el.getBoundingClientRect();
      const d = Math.max(Math.abs(r.left - b.x), Math.abs(r.top - b.y), Math.abs(r.width - b.w), Math.abs(r.height - b.h));
      if (d > 0.5 && A.isShown(el) && (b.w > 0 || b.h > 0)) found.push({ el, d, from: b, to: { x: r.left, y: r.top, w: r.width, h: r.height } });
    }
    // Keep the outermost moved boxes only: their children moved with them.
    const roots = found.filter((f) => !found.some((g) => g.el !== f.el && g.el.contains(f.el)));
    return { hovered: A.describe(hovered), moved: roots.slice(0, 4).map((f) => ({ ...A.describe(f.el), from: f.from, to: f.to })), count: roots.length };
  }, i);
}

export default {
  id: "R5", name: "滑鼠移過去版面位移", severity: 2,
  when: (vp) => WIDTHS.has(vp.id),
  async run(page, ctx) {
    await settle(page);
    const count = await page.evaluate((max) => {
      const A = window.__audit;
      const items = A.clickables().filter((el) => { const r = A.visibleRect(el); return r.width >= 4 && r.height >= 4 && r.top >= 0 && r.bottom <= innerHeight; });
      // Spread the sample over the whole list instead of taking only the first ones.
      const step = Math.max(1, items.length / max);
      const picked = []; for (let i = 0; i < items.length && picked.length < max; i += step) picked.push(items[Math.floor(i)]);
      window.__auditTargets = picked;
      return picked.length;
    }, MAX_TARGETS);
    let saved = await reference(page);
    const out = [];
    for (let i = 0; i < count; i++) {
      let moved = await hover(page, i);
      // A save that starts or ends between the two measurements rewrites the status words and their width. That is not the
      // mouse: measure this target again from a settled page. A page that never stops saving is reported as it is.
      for (let again = 0; again < SAVE_RETAKES && moved?.count && (await saveStamp(page)) !== saved; again++) {
        await settle(page);
        saved = await reference(page);
        moved = await hover(page, i);
      }
      if (moved && moved.count) {
        for (const m of moved.moved) {
          const r = (n) => Math.round(n * 10) / 10;
          out.push({ selector: m.selector, text: m.text, box: { x: m.to.x, y: m.to.y, w: m.to.w, h: m.to.h },
            detail: { whenHovering: `${moved.hovered.selector} "${moved.hovered.text}"`, before: `${r(m.from.x)},${r(m.from.y)} ${r(m.from.w)}×${r(m.from.h)}`, after: `${r(m.to.x)},${r(m.to.y)} ${r(m.to.w)}×${r(m.to.h)}` } });
        }
      }
    }
    await page.mouse.move(1, 1);
    await page.evaluate(() => { delete window.__auditTargets; delete window.__auditBefore; });
    return out;
  },
};
