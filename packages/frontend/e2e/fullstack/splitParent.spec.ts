import { test, expect } from "@playwright/test";
import { closeSideBySide, ready, seedNodes } from "./helpers";

test("setting and changing a parent moves only the chosen pane's note, even after swapping", async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const stamp = Date.now();
  const titles = ["Reading", "Writing", "Seminar", "Coursework"].map(title => `${title} ${stamp}`);
  const [a, b, first, second] = await seedNodes(page, titles.length, { title: i => titles[i] });
  const paneA = page.locator("[data-pane-id=A]");
  const paneB = page.locator("[data-pane-id=B]");
  const parent = async (id: string) => {
    const response = await page.request.get(`/api/nodes/${id}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).parent_id ?? null;
  };
  const choose = async (title: string, id: string) => {
    await paneB.locator(".breadcrumb-move").click();
    const picker = page.locator(".breadcrumb-picker");
    await picker.getByRole("combobox").fill(title);
    await picker.getByRole("option", { name: title, exact: true }).click();
    await expect(paneB.locator(".breadcrumb-trail")).toHaveText(title);
    await expect.poll(() => parent(b)).toBe(id);
    expect(await parent(a)).toBeNull();
    await expect(paneA.locator(".breadcrumb-trail")).toHaveCount(0);
  };
  try {
    await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
    for (const pane of [paneA, paneB]) {
      await expect(pane.getByRole("button", { name: /^(Set parent|放到筆記底下)$/ })).toBeVisible();
    }
    await page.screenshot({ path: testInfo.outputPath("both-top-level.png") });
    await choose(titles[2], first);
    await page.locator("[data-pane-swap]").click();
    await expect.poll(async () => (await paneB.boundingBox())!.x < (await paneA.boundingBox())!.x).toBe(true);
    await choose(titles[3], second);
    await page.screenshot({ path: testInfo.outputPath("new-parent-after-swap.png") });
    await paneB.locator(".breadcrumb-item").click();
    await expect(paneB.locator(".split-pane-name")).toHaveText(titles[3]);
    await expect(paneA.locator(".split-pane-name")).toHaveText(titles[0]);
  } finally {
    await closeSideBySide(page.request, context);
  }
});
