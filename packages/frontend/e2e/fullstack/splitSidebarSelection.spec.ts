import { test, expect } from "@playwright/test";
import { ready, H, closeSideBySide, scrollToSidebarRow } from "./helpers";

test.use({ viewport: { width: 1600, height: 900 } });

test("the shared list follows the pane receiving the note and preserves the other pane", async ({ page }, info) => {
  const ids: string[] = [];
  for (const title of ["Project plan", "Workshop", "Reading list"]) {
    const response = await page.request.post("/api/nodes", { ...H, data: { title, markdown: title } });
    expect(response.ok()).toBeTruthy();
    ids.push((await response.json()).id as string);
  }
  const [a, b, c] = ids;
  try {
    await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
    const left = page.locator("[data-pane-id=A] .split-pane-name");
    const right = page.locator("[data-pane-id=B] .split-pane-name");
    const toggle = page.locator(".notes-sidebar-toggle");
    if (await toggle.getAttribute("aria-pressed") === "false") await toggle.click();
    const selected = page.locator("[data-sb-id]:has(.obsidian-page-button.active)");
    await right.click();
    await (await scrollToSidebarRow(page, c)).locator(".obsidian-page-button").click();
    await expect(right).toContainText("Reading list");
    await expect(left).toContainText("Project plan");
    await page.screenshot({ path: info.outputPath("sidebar-B.png") });
    await expect(selected).toHaveAttribute("data-sb-id", c);
    await left.click();
    await expect(selected).toHaveAttribute("data-sb-id", a);
    await right.click();
    await expect(selected).toHaveAttribute("data-sb-id", c);
    await page.getByRole("button", { name: "Close the right side" }).click();
    await expect(right).toHaveCount(0);
    if (await toggle.getAttribute("aria-pressed") === "false") await toggle.click();
    await expect(selected).toHaveAttribute("data-sb-id", a);
  } finally {
    await closeSideBySide(page.request, page);
  }
});
