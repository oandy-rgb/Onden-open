import { test, expect } from "@playwright/test";
import { ready, H, closeSideBySide } from "./helpers";

test("swapping Tasks with a note keeps the phone Tasks destination", async ({ page, context }, info) => {
  await closeSideBySide(page.request, context);
  const created = await page.request.post("/api/nodes", { ...H, data: { title: "Practice problems", markdown: "Chapter 3" } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await ready(page, `/?view=tasks&right=note:${id}:content`);
    await page.locator("[data-pane-swap]").click();
    await expect(page).toHaveURL(url => url.searchParams.get("node") === id && url.searchParams.get("right") === "page:tasks");
    // Swapping only moves the panes: ✕ closes whichever is in use, here the note's, and leaves tasks.
    await page.locator(".split-pane .split-pane-name").click();
    await page.getByRole("button", { name: "Close Practice problems" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("view") === "tasks" && !url.searchParams.has("right"));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".mobile-bottom-nav").getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("view") === "notes");
    await page.locator(".mobile-bottom-nav").getByRole("button", { name: /Schedule/ }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("view") === "tasks");
    await expect(page.locator(".tasks-page")).toBeVisible();
    await page.screenshot({ path: info.outputPath("phone-tasks.png") });
  } finally {
    await closeSideBySide(page.request, context);
    await page.request.delete(`/api/nodes/${id}`, H);
  }
});
