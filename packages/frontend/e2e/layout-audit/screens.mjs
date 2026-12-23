// The screens that are audited. Each `go(h)` brings the app to that screen from anywhere and leaves it open
// (dialogs and menus stay open: the rules look at the topmost one). Screens a width does not have throw `Skip`.
import { IDS, seedPdfNote, seedInkNote } from "./seed.mjs";
import { installHelpers, waitSaved } from "./env.mjs";
import { AI_STAND_IN } from "../browser-app/helpers/aiStandIn.mjs";
import { makePdf } from "../browser-app/walk/pdf.mjs";

export class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };

async function dragDivider(page, x) {
  const divider = page.locator(".split-divider");
  await divider.waitFor();
  await page.locator(".split-pane .note-relations-children").getByText("子筆記甲", { exact: true }).waitFor();
  // Children come from the first paint. The parent's outgoing link and
  // the long note's two open tasks arrive with the rest of the local copy.
  await page.locator(".split-pane .note-relations-extra").waitFor({ state: "visible" });
  const info = page.locator(`.info-panel[data-note-id="${IDS.long}"] .info-fn`);
  if (await info.isVisible()) await info.locator(".info-fn-count").filter({ hasText: /^2$/ }).first().waitFor();
  const box = await divider.boundingBox();
  await page.mouse.move(box.x + box.width / 2, 160);
  await page.mouse.down();
  await page.mouse.move(x, 160, { steps: 5 });
  await page.mouse.up();
}

/** Open an address inside the app and wait until it has drawn something: the 筆記／任務 button, or what `ready` names. */
async function open(h, query, ready = null) {
  await h.page.goto(h.site.base + query);
  if (ready) await ready(h.page).first().waitFor({ timeout: 60_000 });
  // "attached", not "visible": a phone's full-screen board hides the bar these buttons are in, and the screen is still up.
  else await h.page.getByRole("button", { name: /^(筆記|任務)$/, includeHidden: true }).first().waitFor({ state: "attached", timeout: 60_000 });
  // The shell can render from the local copy before the session restores
  // the account button and layout preferences. Measure the signed-in page.
  if (!h.phone) await h.page.locator(".app-topbar .user-chip").first().waitFor({ state: "attached" });
  await h.page.evaluate(() => document.fonts.ready.then(() => undefined));
  await h.page.waitForTimeout(1100);
  // 「上次離開前…已經存好了」 is the audit's own doing (a screen seeds a note, then opens another address): wait for it to go.
  await h.page.locator(".toast--success", { hasText: "上次離開前" }).waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
  // 「正在開啟…現在先只能看」 shows while a slow machine is still opening the note: measure once it has opened.
  await h.page.locator(".toast--info", { hasText: "正在開啟" }).waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
  await installHelpers(h.page);
  await quietToasts(h);
}
/** The tablet set opens screens by address right after writing, and the app then says 「找回了頁面關閉前最後的 N 項修改」 (a toast that
 *  would sit over every screen and be measured as part of it). It is the audit's own doing, not a screen: it is taken out of the picture. */
async function quietToasts(h) { if (h.vp.tablet) await h.page.addStyleTag({ content: ".toast-stack { display: none !important; }" }).catch(() => {}); }
const note = (id, lens = "editor") => `?view=notes&node=${id}&lens=${lens}`;
const byName = (h, name, opts = {}) => h.page.getByRole(opts.role ?? "button", { name, exact: opts.exact ?? true });
async function click(loc, what) {
  const first = loc.first();
  try { await first.waitFor({ state: "visible", timeout: Number(process.env.AUDIT_CLICK_TIMEOUT_MS ?? 12_000) }); } catch { skip(`找不到「${what}」`); }
  await first.click();
}
async function settle(h, ms = 700) { await h.page.waitForTimeout(ms); await installHelpers(h.page); await quietToasts(h); }
// On narrow desktops the inspector and the notes list take turns. Use the
// visible switch, so the audit also exercises the user's way into the tree.
async function goList(h) {
  if (!h.phone) {
    const toggle = h.page.locator(".app-topbar .notes-sidebar-toggle");
    if (await toggle.getAttribute("aria-pressed") === "false") {
      await toggle.click();
      await settle(h);
    }
    await h.page.locator(".obsidian-sidebar [data-sb-id]").first().waitFor({ state: "visible" });
    return;
  }
  await click(h.page.getByRole("button", { name: "筆記列表" }), "筆記列表"); await settle(h);
  const tab = h.page.getByRole("button", { name: "筆記", exact: true });
  if (await tab.count()) await tab.first().click().catch(() => {});
  await settle(h, 400);
}

// These profiles belong to the layout audit only. The style census has its own widths.
function equalPanes(id, name, query, ready, container) {
  return { id, name, split: true, async go(h) {
    await open(h, query, page => page.locator(`[data-pane-id=B] ${ready}`));
    const widths = [];
    for (const side of ["A", "B"]) {
      const content = h.page.locator(`[data-pane-id=${side}] ${ready}`).first();
      await content.waitFor({ state: "visible" });
      const width = await content.evaluate((el, selector) => el.closest(selector).getBoundingClientRect().width, container);
      if (width !== h.vp.paneWidth) throw new Error(`窗格 ${side} 預期 ${h.vp.paneWidth}px，實測 ${width}px`);
      widths.push(width);
    }
    return { paneWidths: widths };
  } };
}

export const EQUAL_PANES = [
  equalPanes("split-note-equal", "並排：兩則等寬筆記", `${note(IDS.long)}&right=note:${IDS.parent}:content`,
    ".note-document .cm-line", "[data-pane-size]"),
  equalPanes("split-tasks-equal", "並排：兩側等寬週曆", "?view=tasks&right=page:tasks",
    ".tasks-page .tg-day-name", ".tasks-page"),
];

export const SCREENS = [
  { id: "note-long", tablet: true, name: "筆記：長內文、有標籤", go: (h) => open(h, note(IDS.long), page => page.locator(".note-document .cm-content .cm-line")) },
  { id: "split-note-note", split: true, name: "並排：兩則筆記，左側最窄", async go(h) {
    if (h.phone) skip("手機沒有並排");
    await open(h, `${note(IDS.long)}&right=note:${IDS.parent}:content`);
    await dragDivider(h.page, 1);
    await settle(h, 500);
  } },
  { id: "split-note-note-full", split: true, name: "並排：兩則筆記，滿版，右側最窄", async go(h) {
    if (h.phone) skip("手機沒有並排");
    await open(h, `${note(IDS.long)}&right=note:${IDS.parent}:content`);
    // What Settings › Appearance › Width › Edge to edge sets (settings/appearance.ts note.measure): the column is the pane's width, not the window's.
    await h.page.evaluate(() => {
      document.documentElement.style.setProperty("--onden-note-measure", "100cqw");
      document.documentElement.style.setProperty("--onden-note-gutter", "48px");
    });
    await dragDivider(h.page, h.page.viewportSize().width - 1);
    await settle(h, 500);
  } },
  { id: "note-children", name: "筆記：有子筆記", go: (h) => open(h, note(IDS.parent), page => page.locator(".note-relations-children").getByText("子筆記甲", { exact: true })) },
  { id: "note-parent-picker", tablet: true, name: "筆記：打開「移到…」的上層清單（標題上方）", async go(h) {
    await open(h, note(IDS.childB));
    if (h.phone) {
      await click(h.page.getByRole("button", { name: /^此筆記的位置/ }), "手機的位置列"); await settle(h, 500);
      await click(h.page.getByRole("menuitem", { name: "移動到別處…" }), "移動到別處…");
    } else {
      await h.page.locator(".note-topbar").hover();
      await click(h.page.getByRole("button", { name: "移到…", exact: true }), "移到…");
    }
    await settle(h, 700);
  } },
  { id: "note-parent-picker-top", name: "筆記：頂層筆記打開「放到筆記底下」清單", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) await click(h.page.getByRole("button", { name: "放到…" }), "放到…");
    else { await h.page.locator(".note-topbar").hover(); await click(h.page.getByRole("button", { name: "放到筆記底下", exact: true }), "放到筆記底下"); }
    await settle(h, 700);
  } },
  { id: "note-more-menu", name: "筆記：⋯ 選單／手機底部面板", async go(h) {
    await open(h, note(IDS.long));
    await click(h.page.getByRole("button", { name: "更多動作" }), "更多動作"); await settle(h);
  } },
  { id: "note-new-view-menu", name: "筆記：⋯ 選單裡的「新增檢視」", async go(h) {
    await open(h, note(IDS.parent));
    await click(h.page.getByRole("button", { name: "更多動作" }), "更多動作"); await settle(h);
  } },
  { id: "info-features", name: "資訊欄：功能分頁", async go(h) { await open(h, note(IDS.long)); await infoTab(h, "功能"); } },
  { id: "info-tags", name: "資訊欄：標籤分頁", async go(h) { await open(h, note(IDS.long)); await infoTab(h, "標籤"); } },
  { id: "info-relations", name: "資訊欄：關係分頁", async go(h) { await open(h, note(IDS.long)); await infoTab(h, "關係"); } },
  { id: "tree-expanded", name: "側欄筆記樹：展開、選取、長標題", async go(h) {
    await open(h, note(IDS.childB));
    await goList(h);
    const expand = h.page.getByRole("button", { name: "展開", exact: true });
    if (await expand.count()) { await expand.first().click().catch(() => {}); await settle(h); }
  } },
  { id: "tree-selected-parent", name: "側欄筆記樹：選取有子筆記的那一列（展開箭頭）", async go(h) {
    await open(h, note(IDS.parent));
    await goList(h);
  } },
  { id: "tags-list", name: "標籤頁（列表）", async go(h) { await openTag(h); } },
  { id: "tags-table", name: "標籤頁（表格檢視）", async go(h) { await openTag(h); await click(h.page.getByRole("button", { name: "新增檢視" }), "新增檢視"); await settle(h);
    await click(h.page.getByText("表格", { exact: true }), "表格"); await settle(h, 1500); } },
  // The card is hidden everywhere else (env.mjs). It shows only to an account older than the build: build with
  // ONDEN_BUILT_AT_MS far in the future (see the README), or this screen has nothing to look at and says so.
  { id: "whats-new-card", name: "「這次更新」卡片（桌面）／「有新功能」小條（手機）浮在筆記上", async go(h) {
    await open(h, note(IDS.long));
    await h.page.addStyleTag({ content: ".device-notices--whats-new { display: flex !important; }" });
    try { await h.page.locator(".device-notices--whats-new").first().waitFor({ state: "visible", timeout: 12_000 }); }
    catch { skip("這個建置不會對新帳號顯示卡片（要用 ONDEN_BUILT_AT_MS 建一個「未來」的建置）"); }
    // A short-lived startup indicator can hide the button. Keep the same
    // status strip on screen with a real offline transition and check both.
    if (h.phone) {
      const context = h.page.context();
      await context.setOffline(true);
      try {
        await h.page.evaluate(() => window.dispatchEvent(new Event("offline")));
        const strip = h.page.locator(".mobile-sync-strip");
        await strip.waitFor({ state: "visible" });
        const action = h.page.locator(".device-notices--whats-new button").first();
        const button = await action.boundingBox();
        const bar = await strip.boundingBox();
        if (!button || !bar || button.y + button.height > bar.y) throw new Error("同步列遮住更新通知");
        await action.click({ trial: true });
      } finally {
        await context.setOffline(false);
        await h.page.evaluate(() => window.dispatchEvent(new Event("online")));
      }
    }
  } },
  // 日記 is the 任務 page's 日記 panel (a phone: its 日記 tab) while 任務 is on: ?view=daily opens it there. The month to
  // pick a day is the 任務 page's left column (a phone: ‹ › above the journal), drawn in 「任務」 below.
  { id: "daily", name: "任務：日記", go: (h) => open(h, "?view=daily") },
  { id: "tasks", tablet: true, name: "任務", go: openTasks },
  { id: "inbox", name: "收件匣", async go(h) {
    await open(h, note(IDS.long));
    await goList(h);
    await click(h.page.getByRole("button", { name: "收件匣" }).or(h.page.getByRole("tab", { name: "收件匣" })), "收件匣"); await settle(h);
  } },
  { id: "search-sidebar", name: "搜尋（側欄）", async go(h) {
    await open(h, note(IDS.long));
    await goList(h);
    await click(h.page.getByRole("button", { name: "搜尋筆記" }), "搜尋筆記");
    await h.page.keyboard.type("版面"); await settle(h, 1200);
  } },
  { id: "search-palette", name: "搜尋（指令面板）", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) { await click(h.page.getByRole("button", { name: "筆記列表" }), "筆記列表"); await settle(h); await click(h.page.getByRole("button", { name: "搜尋", exact: true }), "搜尋"); }
    else await h.page.keyboard.press("Control+k");
    await settle(h, 600); await h.page.keyboard.type("版面"); await settle(h, 1000);
  } },
  { id: "settings", tablet: true, name: "設定", async go(h) { await openSettings(h); } },
  { id: "settings-more", name: "設定（其他分頁）", async go(h) { await openSettings(h, 2); } },
  // On a phone (900 wide and below) the board fills the screen and has no 筆記／任務 button: wait for its cards.
  { id: "canvas", name: "白板", go: (h) => open(h, note(IDS.parent, "canvas"), (page) => page.locator(".react-flow__node")) },
  { id: "split-board", split: true, name: "並排：同張白板", async go(h) {
    if (h.phone) skip("手機沒有並排");
    await open(h, `${note(IDS.parent, "canvas")}&right=note:${IDS.parent}:canvas`, page => page.locator(".split-pane .react-flow__node"));
  } },
  { id: "slides", tablet: true, name: "簡報檢視", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) { await click(h.page.getByRole("button", { name: "資訊" }), "資訊"); await settle(h); }
    const features = h.page.getByRole("tab", { name: "功能" }); // the info panel remembers its last tab
    if (await features.count()) { await features.first().click(); await settle(h, 400); }
    await click(h.page.getByRole("button", { name: /簡報/ }).or(h.page.getByRole("tab", { name: /簡報/ })), "簡報"); await settle(h, 1500);
  } },
  { id: "history", tablet: true, name: "歷史", async go(h) {
    await open(h, note(IDS.long));
    await click(h.page.getByRole("button", { name: /打開這篇筆記的歷史/ }), "歷史"); await settle(h, 1200);
  } },
  // 預設收起、打開才看得到問題的面板：收起的樣子是上面的「任務」，這裡量打開到半版的清單。
  { id: "tasks-todo-half", name: "任務：「待辦」面板半版", async go(h) {
    phoneOnly(h);
    await openTasks(h);
    await click(h.page.getByRole("button", { name: /^待辦/ }), "待辦"); await settle(h);
    await h.page.locator(".cal-todo .tk-row").first().waitFor({ state: "visible" });
  } },
  { id: "create-panel", tablet: true, name: "建立面板（＋）", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) { await click(h.page.getByRole("button", { name: "捕捉" }), "捕捉"); }
    else await openCreate(h);
    await settle(h);
  } },

  // ── The phone's fixed layers: the bottom bar (with the raised +), the sync strip, a docked panel, and notes that fill the screen ──
  // Fixed layers on screen are printed with `--layers` (and kept in the --json file): the audit lists them, this file does not repeat them.
  { id: "pdf-note-top", name: "PDF 筆記：剛打開，沒有捲動", go: (h) => openPdf(h) },
  { id: "pdf-note-scrolled", name: "PDF 筆記：捲到工具列", async go(h) {
    await openPdf(h);
    await h.page.evaluate(() => { const s = document.scrollingElement; s.scrollTop = s.scrollHeight; }); // as far down as the page goes: the bottom bar's room is the page's own
    await settle(h, 500);
  } },
  { id: "ink-note", name: "手寫筆記：手寫分頁", async go(h) {
    const viewId = await seedInkNote(h.page); await waitSaved(h.page);
    await open(h, note(IDS.inkNote));
    await click(h.page.getByRole("tab", { name: "手寫" }), `手寫分頁（${viewId}）`);
    await h.page.waitForSelector(".ink-note-toolbar", { timeout: 30_000 });
    await settle(h, 800);
  } },
  { id: "phone-sync-strip", name: "手機：底部導覽列上方的同步列（離線）", async go(h) {
    phoneOnly(h);
    await open(h, note(IDS.long));
    await goOffline(h);
  } },
  { id: "create-panel-sync-strip", name: "手機：同步列顯示時打開建立面板", async go(h) {
    phoneOnly(h);
    await open(h, note(IDS.long));
    await goOffline(h);
    await click(h.page.getByRole("button", { name: "捕捉" }), "捕捉"); await settle(h);
  } },

  // The reading (RSS) page opened straight from its address: the shell's top bar and bottom bar must come out with a real box there (R17).
  { id: "rss-direct", name: "閱讀（RSS）頁：直接用網址打開", async go(h) {
    await h.page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) }));
    await waitSaved(h.page);
    await open(h, "?view=rss");
    await h.page.waitForSelector(".rss-reader", { timeout: 30_000 });
    await settle(h, 600);
  } },

  // ── The note's AI bar docked on the bottom bar. Last on purpose: it installs the AI stand-in for the rest of the run. ──
  { id: "ai-bar-bar", name: "手機：AI 面板收成一條（停在底部導覽列上）", go: (h) => openAiBar(h, "bar") },
  { id: "ai-bar-half", name: "手機：AI 面板半高", go: (h) => openAiBar(h, "half") },
  { id: "ai-bar-full", name: "手機：AI 面板全高", go: (h) => openAiBar(h, "full") },
  { id: "ai-bar-sync-strip", name: "手機：AI 面板半高＋同步列", async go(h) { await openAiBar(h, "half"); await goOffline(h); } },
  { id: "ai-bar-create-panel", name: "手機：AI 面板收成一條時打開建立面板", async go(h) {
    await openAiBar(h, "bar");
    await click(h.page.getByRole("button", { name: "捕捉" }), "捕捉"); await settle(h);
  } },
  { id: "ai-bar-pdf-note", name: "手機：PDF 筆記底下停著 AI 面板", async go(h) { await openAiBar(h, "bar", "pdf"); } },
];

// ── Tablet-only screens (run.mjs --set tablet): the owner's tablet, 2026-11-17. Each leaves its surface open for the rules. ──
const tabletNote = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A note of its own with `layouts` as saved views (the tab row then has 1 + layouts.length tabs), made through the app's routes like the seed. */
async function noteWithViews(h, id, title, layouts) {
  await h.page.evaluate(async ({ id, title, layouts }) => {
    const send = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await send("/api/nodes", { id, title, markdown: "內文。\n\n- 一\n- 二\n" });
    for (const [name, layout] of layouts) await send(`/api/nodes/${id}/views`, { name, layout });
  }, { id, title, layouts });
  await open(h, note(id));
}
const THREE_TABS = [["表格", "table"], ["看板", "kanban"]];
const FIVE_TABS = [["表格", "table"], ["看板", "kanban"], ["白板", "canvas"], ["簡報", "slides"]];

SCREENS.push(
  { id: "view-tabs-3", tabletOnly: true, name: "筆記：檢視分頁列有 3 個分頁", async go(h) { await noteWithViews(h, tabletNote(301), "三個分頁的筆記", THREE_TABS); } },
  { id: "view-tabs-5", tabletOnly: true, name: "筆記：檢視分頁列有 5 個分頁", async go(h) { await noteWithViews(h, tabletNote(302), "五個分頁的筆記", FIVE_TABS); } },
  { id: "note-ink", tabletOnly: true, name: "筆記：手寫分頁", async go(h) {
    await open(h, note(IDS.parent));
    await click(h.page.getByRole("button", { name: "新增檢視" }), "新增檢視");
    await click(h.page.locator("dialog[open], [role=dialog]").getByText("手寫", { exact: true }), "手寫");
    await h.page.locator(".page-ink-surface").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => skip("手寫頁沒有出現"));
    await settle(h, 800);
  } },
  { id: "note-pdf", tabletOnly: true, name: "筆記：上傳的 PDF", async go(h) {
    await open(h, note(IDS.long));
    await openCreate(h);
    const panel = h.page.locator(".create-sheet-popover");
    await click(panel.getByRole("radio", { name: "上傳檔案", exact: true }), "上傳檔案");
    const [chooser] = await Promise.all([h.page.waitForEvent("filechooser", { timeout: 12_000 }).catch(() => skip("沒有出現檔案選擇器")), panel.getByRole("button", { name: "建立", exact: true }).click()]);
    await chooser.setFiles({ name: "layout-audit.pdf", mimeType: "application/pdf", buffer: makePdf() });
    await h.page.locator(".center-lens-bar").getByRole("tab", { name: "PDF", exact: true, selected: true }).waitFor({ state: "visible", timeout: 60_000 });
    // Drawn (a canvas with dark pixels) or the viewer's own failure text: either one ends the wait.
    await h.page.waitForFunction(() => document.body.innerText.includes("無法載入這份 PDF") || [...document.querySelectorAll("canvas")].some((c) => !c.closest(".page-ink-surface") && c.width > 200 && c.height > 200), null, { timeout: 20_000 }).catch(() => {});
    await settle(h, 800);
  } },
  { id: "slides-layouts", tabletOnly: true, name: "簡報：版型清單", async go(h) {
    await noteWithViews(h, tabletNote(303), "簡報的筆記", [["簡報", "slides"]]);
    await click(h.page.getByRole("tab", { name: "簡報" }), "簡報分頁"); await settle(h, 1200);
    await click(h.page.getByRole("button", { name: /^版型/ }), "版型"); await settle(h, 700);
  } },
  { id: "create-place-picker", tabletOnly: true, name: "建立面板：選位置", async go(h) {
    await open(h, note(IDS.long));
    await openCreate(h); await settle(h, 600);
    await click(h.page.locator(".create-sheet-popover").getByRole("button", { name: /^放在/ }), "放在"); await settle(h, 800);
  } },
);

async function openTasks(h) {
  await open(h, "?view=tasks");
  // A phone remembers its last tab, and the 日記 screen before this one leaves it on 日記: go to the day's calendar.
  if (h.phone) { await click(h.page.getByRole("tab", { name: "一天", exact: true }), "一天"); await settle(h, 500); }
}

function phoneOnly(h) { if (!h.phone) skip("只有手機版面有底部導覽列"); }
/** The sync strip shows while the app is offline or has writes waiting. The browser is told it is offline (navigator.onLine and the
 *  event the app listens to) but the network stays up: a real offline switch would also stop the lazy chunks the screens still load.
 *  The next page load (every screen starts with one) is online again. */
async function goOffline(h) {
  await h.page.evaluate(() => { Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }); window.dispatchEvent(new Event("offline")); });
  try { await h.page.waitForSelector(".mobile-sync-strip", { timeout: 10_000 }); } catch { skip("離線後同步列沒有出現"); }
  await settle(h, 500);
}
/** A PDF note, opened with nothing scrolled. The pages need pdf.js and its worker, so wait for the first page to be drawn. */
async function openPdf(h) {
  await seedPdfNote(h.page); await waitSaved(h.page);
  await open(h, note(IDS.pdfNote));
  await h.page.waitForSelector(".pdf-node-bar", { timeout: 30_000 });
  await h.page.waitForSelector(".pdf-node-content canvas", { timeout: 30_000 });
  await settle(h, 800);
}
/** The note's AI conversation as the docked panel at one of its three heights; `on` is the long note (default) or the PDF note. */
async function openAiBar(h, height, on = "long") {
  phoneOnly(h);
  const context = h.page.context();
  if (!h.aiReady) {
    await context.addInitScript(AI_STAND_IN); // answers /api/ai/panel-chat*; takes effect on the next load
    await h.page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) }));
    await waitSaved(h.page);
    h.aiReady = true;
  }
  if (on === "pdf") { await seedPdfNote(h.page); await waitSaved(h.page); }
  await open(h, note(on === "pdf" ? IDS.pdfNote : IDS.long));
  await click(h.page.getByRole("button", { name: "問 AI 這則筆記" }), "問 AI 這則筆記");
  await h.page.waitForSelector(".ui-sheet-dock", { timeout: 30_000 });
  await h.page.locator(".toast--info", { hasText: "正在開啟" }).waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
  const dock = h.page.locator(".ui-sheet-dock");
  if (height === "bar") await dock.locator(".ui-sheet-header__actions button").last().click();
  if (height === "full") await dock.getByRole("button", { name: "全螢幕" }).click();
  await h.page.waitForFunction((want) => document.querySelector(".ui-sheet-dock")?.getAttribute("data-height") === want, height, { timeout: 10_000 });
  await settle(h, 700);
}

/** 建立 面板。 */
async function openCreate(h) {
  await goList(h);
  await click(h.page.getByRole("button", { name: "建立", exact: true }), "建立");
}

async function infoTab(h, name) {
  const toggle = h.page.getByRole("button", { name: "資訊", exact: true }).first();
  if (h.phone) { await click(toggle, "資訊"); await settle(h); }
  else if ((await toggle.getAttribute("aria-pressed").catch(() => null)) === "false") { await toggle.click(); await settle(h); }
  await click(h.page.getByRole("tab", { name }).or(h.page.getByRole("button", { name, exact: true })), `資訊欄的「${name}」`);
  await settle(h);
}
async function openTag(h) {
  await open(h, note(IDS.long));
  if (h.phone) { await click(h.page.getByRole("button", { name: "筆記列表" }), "筆記列表"); await settle(h); await click(h.page.getByRole("button", { name: "標籤", exact: true }), "標籤"); await settle(h); }
  else await goList(h);
  // The sidebar's 標籤 section stays folded once something folded it (the 「展開」 button of the tree does).
  if (!(await h.page.getByRole("button", { name: /打開 #專案/ }).count())) { await h.page.getByRole("button", { name: "標籤", exact: true }).first().click().catch(() => {}); await settle(h, 500); }
  await click(h.page.getByRole("button", { name: /打開 #專案/ }).or(h.page.getByRole("link", { name: /打開 #專案/ })), "標籤 #專案"); await settle(h, 1200);
}
async function openSettings(h, which = 1) {
  await open(h, note(IDS.long));
  if (h.phone) await goList(h);
  // A computer has the gear at the end of the top bar; a phone has the row in the avatar's sheet.
  if (!h.phone) { await click(h.page.locator(".app-topbar .topbar-settings"), "設定"); await settle(h, 1000); }
  else {
    await click(h.page.getByRole("button", { name: /^我/ }).or(h.page.getByRole("button", { name: "帳號" })), "帳號選單"); await settle(h);
    await click(h.page.getByRole("button", { name: "設定", exact: true }), "設定"); await settle(h, 1000);
  }
  if (which === 2) {
    await click(h.page.getByRole("dialog").getByRole("button", { name: "外觀" }), "設定的「外觀」"); await settle(h, 800);
  }
}

// ── Screens only the style census visits (`census: true`; layout-audit/run.mjs leaves them out so its baseline and
// its running time stay as they were). They use the extra data of seed.mjs `seedCensusData`. `empty: true` runs in a
// workspace with the sample notes cleared; `after(h)` undoes what the screen changed in the browser.
import { CENSUS_IDS } from "./seed.mjs";

// A row of the list, or 「row › step」: a long tool opens from one row of its page.
const SETTINGS_PAGES = ["書寫", "書寫 › 編輯器工具列", "語言與時間", "外觀 › 導覽列", "功能", "資料與備份", "關於 Onden", "關於 Onden › 更新紀錄"];
async function settingsPage(h, path) {
  await openSettings(h);
  const dialog = h.page.getByRole("dialog");
  // (The first page, 「我」, is what the plain `settings` screen shows.) The 「新」 mark is part of a row's name, so the name is matched at the start.
  for (const name of path.split(" › ")) {
    await click(dialog.getByRole("button", { name: new RegExp(`^${name}`) }).first(), `設定的「${name}」`); await settle(h, 800);
  }
}

export const CENSUS_SCREENS = [
  { id: "note-callouts", name: "筆記：提示框、清單、行內樣式", go: (h) => open(h, note(CENSUS_IDS.callouts)) },
  { id: "note-image", name: "筆記：有圖片", go: (h) => open(h, note(CENSUS_IDS.image)) },
  { id: "note-ink", name: "手寫頁", go: (h) => open(h, note(CENSUS_IDS.ink)) },
  { id: "note-pdf", name: "PDF 筆記", async go(h) { await open(h, note(CENSUS_IDS.pdf)); await settle(h, 2500); } },
  { id: "day-with-notes", name: "日記：有內容的一天", go: (h) => open(h, `?view=daily&date=${new Date().toISOString().slice(0, 10)}`) },
  { id: "ai-panel", name: "AI 面板：有一段對話", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) await click(h.page.getByRole("button", { name: "問 AI 這則筆記" }), "問 AI 這則筆記");
    else await infoTab(h, "AI");
    await settle(h, 900);
  } },
  { id: "account-menu", name: "帳號選單／帳號面板", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) await goList(h);
    await click(h.page.getByRole("button", { name: /^我/ }).or(h.page.getByRole("button", { name: "帳號" })), "帳號"); await settle(h);
  } },
  { id: "phone-more-sheet", name: "手機：底部列的「更多」面板", async go(h) {
    if (!h.phone) skip("只有手機版面有底部列");
    await open(h, note(IDS.long));
    await click(h.page.getByRole("button", { name: /^(更多|More)$/ }), "更多"); await settle(h);
  } },
  { id: "tasks-sheet", name: "任務：打開一則任務", async go(h) {
    await open(h, "?view=tasks");
    // The sheet opens from a row of 待辦 (the page is a calendar since 2026-12-08; today's tasks are on the grid).
    await click(h.page.getByText("隨時可做的任務", { exact: true }), "隨時可做的任務"); await settle(h, 800);
  } },
  { id: "search-empty", name: "搜尋：沒有結果", async go(h) {
    await open(h, note(IDS.long));
    if (h.phone) await goList(h);
    await click(h.page.getByRole("button", { name: "搜尋筆記" }), "搜尋筆記");
    await h.page.keyboard.type("zzzzqqqq"); await settle(h, 1200);
  } },
  { id: "note-missing", name: "錯誤：筆記不存在", go: (h) => open(h, note("00000000-0000-4000-8000-0000000009ff")) },
  { id: "offline", name: "離線狀態", async go(h) {
    await open(h, note(IDS.long));
    // This static browser app loads the local save notice after the editor. Let its styles finish before disconnecting.
    // Network idle can precede the worker's ready signal and the lazy import it starts.
    await h.page.waitForFunction(() => Array.from(document.styleSheets).some((sheet) =>
      sheet.href?.startsWith(location.origin + "/") && Array.from(sheet.cssRules).some((rule) => rule.selectorText === ".trial-dialog")
    ), undefined, { timeout: 60_000 });
    await h.page.context().setOffline(true);
    await h.page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await settle(h, 1500);
  }, async after(h) { await h.page.context().setOffline(false); await h.page.evaluate(() => window.dispatchEvent(new Event("online"))); } },
  { id: "empty-notes", name: "空狀態：還沒有任何筆記", empty: true, go: (h) => open(h, "?view=notes") },
  { id: "empty-tasks", name: "空狀態：沒有任務", empty: true, go: (h) => open(h, "?view=tasks") },
  { id: "empty-daily", name: "空狀態：日記沒有內容", empty: true, go: (h) => open(h, "?view=daily") },
  ...SETTINGS_PAGES.map((name, i) => ({ id: `settings-${i + 1}`, name: `設定：${name}`, go: (h) => settingsPage(h, name) })),
].map((s) => ({ ...s, census: true }));
SCREENS.push(...CENSUS_SCREENS);
