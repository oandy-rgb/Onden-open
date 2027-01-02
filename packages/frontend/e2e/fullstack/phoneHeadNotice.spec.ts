import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { defaultSpaceId, expectOfflineReady, H, ready } from "./helpers";

// A phone's note bar while a save waits: "Put under…" and "Waiting to sync" share little room. The words give way (an
// ellipsis); the icon keeps its size and nothing is drawn over the notice.
for (const width of [390, 360]) {
  test.describe(`note bar at ${width} while offline`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true });
    test("the icon before Put under… stays whole and clear of the notice", async ({ page, request, context }) => {
      const res = await request.post("/api/nodes", { ...H, data: { title: `Bar ${randomUUID().slice(0, 8)}`, markdown: "Start", space_id: await defaultSpaceId(request) } });
      expect(res.ok(), `create: ${res.status()}`).toBeTruthy();
      await ready(page, `/?view=notes&node=${(await res.json() as { id: string }).id}`);
      const editor = page.locator(".cm-content").first();
      await expect(editor).toBeVisible();
      await expectOfflineReady(page);
      await context.setOffline(true);
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" offline");
      await expect(page.locator(".obsidian-save-state")).toHaveText("Waiting to sync");
      const icon = (await page.locator(".pnl-put svg").boundingBox())!;
      const words = (await page.locator(".pnl-put span").boundingBox())!;
      const notice = (await page.locator(".obsidian-save-state").boundingBox())!;
      expect(icon.width).toBe(16);
      expect(words.x + words.width).toBeLessThanOrEqual(notice.x);
    });
  });
}
