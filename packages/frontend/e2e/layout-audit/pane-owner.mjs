import assert from "node:assert/strict";
import { installHelpers, launch, openApp, startSite } from "./env.mjs";
import { IDS } from "./seed.mjs";

// The same tag on both sides, first its member list and then its saved table.
// A different tab on each side makes a swap observable even with identical titles.
const browser = await launch(), site = await startSite(process.env.DIST_BROWSER);
let activePage;
try {
  const tag = IDS.projectTag;
  const members = ["版面檢查用的長筆記", "有子筆記的父筆記"].sort();
  let table;
  const { page, errors } = await openApp(browser, site, {
    width: 1606, height: 900, storage: { "onden.inspectorOpen": "0", "onden.sidebarCollapsed": "1" },
  }, {
    extraSeed: async page => {
      table = await page.evaluate(async id => {
        const response = await fetch(`/api/tags/${id}/views`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "專案表", layout: "table", visible_fields: ["title"] }),
        });
        if (!response.ok) throw new Error(await response.text());
        return (await response.json()).id;
      }, tag);
      assert.ok(table);
    },
  });
  activePage = page;
  await page.goto(`${site.base}?view=notes&node=${tag}&lens=editor&right=note:${tag}:content`);
  await installHelpers(page);
  const pane = id => page.locator(`[data-pane-id=${id}]`);
  const tab = (id, key) => pane(id).locator(`[data-tab-key="${key}"]`);
  const swap = page.locator("[data-pane-swap]");
  const shot = async name => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}-${name}.png` });
  };
  async function check(id, key) {
    const host = pane(id);
    const saved = key === table;
    const title = host.locator(saved ? ".view-pane-title" : ".schema-lens-title");
    const rows = host.locator(saved ? ".cv-table-title" : ".tag-members-section .tag-member-title");
    await rows.nth(1).waitFor();
    assert.deepEqual((await rows.allTextContents()).sort(), members);
    assert.equal(await title.textContent(), "#專案");
    assert.equal(await host.locator(".split-pane-name").textContent(), "專案");
    assert.equal(await tab(id, key).getAttribute("aria-selected"), "true");
    assert.equal(await host.locator(".view-tab[aria-selected=true]").count(), 1);
    await page.evaluate(() => document.fonts.ready);
    const metrics = await title.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const pane = el.closest("[data-pane-id]").getBoundingClientRect();
      const visible = window.__audit.visibleRect(el);
      return { left: pane.left, top: rect.top, width: pane.width,
        fits: !!visible && visible.width + 1 >= rect.width && visible.height + 1 >= rect.height
          && rect.left >= pane.left - 1 && rect.right <= pane.right + 1 && el.scrollWidth <= el.clientWidth };
    });
    assert(metrics.fits, JSON.stringify(metrics));
    return metrics;
  }
  async function pair(name, a, b, reversed) {
    const left = await check("A", a), right = await check("B", b);
    assert.equal(left.left > right.left, reversed);
    assert.equal(left.width, right.width);
    if (a === b) assert(Math.abs(left.top - right.top) <= 1, JSON.stringify({ left, right }));
    const url = new URL(page.url()).searchParams;
    assert.equal(url.get("node"), tag);
    assert.equal(url.get("tab") ?? "content", reversed ? b : a);
    assert.equal(url.get("right"), `note:${tag}:${reversed ? a : b}`);
    console.log(name, JSON.stringify({ A: left, B: right }));
    await shot(name);
  }
  async function openMenu(id, label) {
    const button = pane(id).getByRole("button", { name: label, exact: true });
    await button.click();
    const menu = page.getByRole("menu", { name: label, exact: true });
    await menu.waitFor();
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    assert.equal(await page.getByRole("button", { name: label, exact: true, expanded: true }).count(), 1);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.equal(await button.getAttribute("aria-expanded"), "false");
  }

  await pair("list", "content", "content", false);
  await openMenu("A", "標籤動作");
  await tab("B", table).click();
  await pair("mixed", "content", table, false);
  await swap.click();
  await pair("swapped", "content", table, true);
  await openMenu("B", "檢視選項");
  await tab("A", table).click();
  await pair("tables", table, table, true);
  await openMenu("A", "檢視選項");
  await swap.click();
  await pair("restored", table, table, false);
  await tab("B", "content").click();
  await openMenu("B", "標籤動作");
  await pair("independent", table, "content", false);
  // Editing fields from a saved view must return to the member list in the
  // originating pane, even when its neighbour already shows the same tag.
  for (const id of ["A", "B"]) {
    if (id === "B") {
      await swap.click();
      await tab("B", table).click();
      await check("B", table);
    }
    await pane(id).getByRole("button", { name: "新增檢視", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新增檢視" });
    await dialog.getByRole("button", { name: "看板", exact: true }).click({ timeout: 5000 });
    await dialog.getByRole("button", { name: "編輯欄位" }).click();
    await dialog.waitFor({ state: "hidden" });
    await pane(id).getByRole("group", { name: "欄位", exact: true }).locator("button:focus").waitFor({ timeout: 5000 });
    await shot("fields-" + id);
    const focused = await page.evaluate(() => document.activeElement.closest("[data-pane-id]")?.dataset.paneId);
    assert.equal(focused, id, "field focus must stay in the source pane");
    await pair("fields-list-" + id, "content", "content", id === "B");
  }
  // The field check left B on the visual left. Click the same member from
  // each host, then return in the pane that actually received the note.
  for (const reversed of [true, false]) {
    if (!reversed) await swap.click();
    for (const key of ["content", table]) {
      for (const id of ["A", "B"]) {
        await tab(id, key).click();
        await check(id, key);
      }
      for (const source of ["A", "B"]) {
        const other = source === "A" ? "B" : "A";
        for (const modifier of ["Control", "Meta", null]) {
          const target = modifier ? other : source;
          const stay = modifier ? source : other;
          const name = [reversed ? "swapped" : "original", key === table ? "table" : "list", source, modifier ?? "plain"].join("-");
          const rows = pane(source).locator(key === table ? ".cv-table-title" : ".tag-member-title");
          await rows.filter({ hasText: "有子筆記的父筆記" }).click({ modifiers: modifier ? [modifier] : [] });
          const title = page.locator("[data-pane-id] .obsidian-title-input:visible");
          await title.waitFor({ timeout: 10000 });
          const opened = await title.evaluate(el => el.closest("[data-pane-id]").dataset.paneId);
          console.log(name, "opened", opened, "expected", target);
          assert.equal(opened, target, name);
          assert.equal(await title.inputValue(), "有子筆記的父筆記");
          await check(stay, key);
          const url = new URL(page.url()).searchParams;
          const onLeft = (target === "A") !== reversed;
          assert.equal(url.get("node"), onLeft ? IDS.parent : tag);
          assert.equal(url.get("right"), onLeft ? `note:${tag}:${key}` : `note:${IDS.parent}:content`);
          if (modifier === "Control") await shot(name);
          await title.focus();
          await page.keyboard.press("Alt+ArrowLeft");
          await check(target, key);
          await check(stay, key);
        }
      }
    }
  }
  assert.deepEqual(errors, []);
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    const path = `${process.env.SHOTS ?? "/tmp/pane-owner"}-failed.png`;
    console.error("owner failure", activePage.url(), path);
    for (const id of ["A", "B"]) {
      const host = activePage.locator(`[data-pane-id=${id}]`);
      const tabs = await host.locator(".view-tab[aria-selected=true]").evaluateAll(els =>
        els.map(el => ({ key: el.dataset.tabKey, name: el.textContent })));
      const members = await host.locator(".tag-members-section .tag-member-title:visible, .cv-table-title:visible").allTextContents();
      console.error(id, { tabs, visibleMembers: members.length, members });
    }
    await activePage.screenshot({ path }).catch(err => console.error("screenshot", err));
  }
  throw error;
} finally {
  await browser.close();
  site.close();
}
