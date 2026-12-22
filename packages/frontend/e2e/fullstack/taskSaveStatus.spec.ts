import { test, expect } from "@playwright/test";
import { H, openTodo, ready, taskRow } from "./helpers";

// Hold a real PATCH before the server sees it. The optimistic tick alone is
// not confirmation, and the queue counter excludes the tab's own active send.
for (const width of [1280, 390, 320]) {
  test(`a slow task tick shows one pending line until accepted at ${width}px`, async ({ page, request }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const title = `Read ${Date.now()}`;
    const created = await request.post("/api/nodes", { ...H, data: { title, markdown: "" } });
    expect(created.ok()).toBe(true);
    const note = await created.json();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const result = await request.post(`/api/nodes/${note.id}/tasks`, { ...H, data: { title } });
      expect(result.ok()).toBe(true);
      const task = await result.json();
      const path = `/api/tasks/${task.id}`;
      await ready(page, "/?view=tasks");
      await openTodo(page);
      const row = taskRow(page, title);
      const line = page.locator(".tasks-page .tasks-waiting");
      await expect(row).toBeVisible();
      await expect(line).toHaveCount(0);
      await page.route(path, async route => {
        if (route.request().method() === "PATCH") await held;
        await route.continue();
      });
      const accepted = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PATCH");
      await row.getByRole("checkbox").click();
      await expect(row).toHaveClass(/tk-row--done/);
      await expect(line).toHaveText("Waiting for changes to be confirmed…");
      await expect(line).toBeInViewport({ ratio: 1 });
      expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`waiting-${width}.png`) });
      release();
      expect((await accepted).ok()).toBe(true);
      await expect(line).toHaveCount(0);
      await expect(row).toHaveClass(/tk-row--done/);
      await page.screenshot({ path: info.outputPath(`confirmed-${width}.png`) });
    } finally {
      release();
      await request.delete(`/api/nodes/${note.id}`, H);
    }
  });
}
