// A phone has no side by side (owner, 2026-11-08): an address with right= shows only the left note,
// and the phone neither opens nor writes the account's pane.
import { test, expect, type Page } from "@playwright/test";
import { ready, H, closeSideBySide } from "./helpers";

async function note(page: Page, title: string, markdown: string) {
  const res = await page.request.post("/api/nodes", { ...H, data: { title, markdown } });
  expect(res.ok()).toBe(true);
  return (await res.json()).id as string;
}

test.describe("phone: one note, no right side", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("right= is ignored and nothing of side by side is drawn", async ({ page }) => {
    const stamp = Date.now();
    const a = await note(page, `Phone left ${stamp}`, "left");
    const b = await note(page, `Phone right ${stamp}`, "right");
    await ready(page, `/?view=notes&node=${a}&right=${encodeURIComponent(`note:${b}:content`)}`);
    await expect(page.locator(".split-pane, .split-drop")).toHaveCount(0);
    await expect(page).not.toHaveURL(/right=/);
  });
});

// Static R11 profiles start with two equal notes. Keep this window alive
// through phone layout and check the visual order after a swap as well.
test("swapped notes return at equal widths after phone layout", async ({ page }, info) => {
  const { default: r11 } = await import("../layout-audit/rules/r11-split-pane-clip.mjs");
  await closeSideBySide(page.request, page);
  await page.addInitScript(() => {
    localStorage.setItem("onden.sidebarCollapsed", "1");
    localStorage.setItem("onden.inspectorOpen", "0");
  });
  const body = "這段文字會隨著欄寬自動換行。".repeat(12);
  const a = await note(page, "晨間筆記", "早安！" + body);
  const b = await note(page, "晚間筆記", "晚安！" + body);
  await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
  const start = await page.evaluate(() => performance.timeOrigin);
  const notes = page.locator("[data-pane-size] .note-document .cm-content");
  await page.locator("[data-pane-swap]").click();
  const swapped = (url: URL) => url.searchParams.get("node") === b && url.searchParams.get("right") === `note:${a}:content`;
  await expect(page).toHaveURL(swapped);
  for (const [phone, width] of [[900, 450], [390, 600], [900, 900]] as const) {
    await page.setViewportSize({ width: phone, height: 844 });
    await expect(page.locator(".split-pane, .split-divider, [data-pane-swap]")).toHaveCount(0);
    await expect(page).toHaveURL(url => url.searchParams.get("node") === a && !url.searchParams.has("right"));
    await expect(page.locator(".note-document .cm-content")).toContainText("早安！");
    await page.screenshot({ path: info.outputPath(`phone-${phone}-before-${width}.png`) });

    await page.setViewportSize({ width: 2 * width + 6, height: 844 });
    await expect(page).toHaveURL(swapped);
    await expect(notes).toHaveCount(2);
    await expect(page.locator("[data-pane-id=A] .note-document .cm-content")).toContainText("早安！");
    await expect(page.locator("[data-pane-id=B] .note-document .cm-content")).toContainText("晚安！");
    await expect.poll(() => notes.evaluateAll(nodes => nodes.map(node => {
      const box = node.closest("[data-pane-size]")!.getBoundingClientRect();
      return [node.closest("[data-pane-id]")!.getAttribute("data-pane-id"), box.x, box.width];
    }).sort())).toEqual([["A", width + 6, width], ["B", 0, width]]);
    await page.evaluate(() => document.fonts.ready);
    expect(await r11.run(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath(`swapped-${width}.png`) });
  }
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  await closeSideBySide(page.request, page);
});
