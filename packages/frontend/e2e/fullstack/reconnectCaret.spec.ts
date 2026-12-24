import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { expectOfflineReady, H, ready } from "./helpers";

// The connection comes back while a person is typing a note: the membership check covers the page for a moment (it takes the
// focus, keeps the keys and hands them back). The rest of the sentence has to land where they were writing. With or without
// live editing: it is the same editor.

const editor = (page: Page) => page.locator(".cm-content").first();

test("typing while the connection comes back stays where the caret was", async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const res = await request.post("/api/nodes", { ...H, data: { title: `Reconnect ${randomUUID().slice(0, 8)}`, markdown: "First line" } });
  expect(res.ok(), `create: ${res.status()}`).toBeTruthy();
  const id = (await res.json() as { id: string }).id;
  await ready(page, `/?view=notes&node=${id}`);
  await expectOfflineReady(page);
  await editor(page).click();
  await page.keyboard.press("Control+End");
  // every time the check takes the keys, so that the run shows it really stood in the way of the typing
  await page.evaluate(() => {
    const seen = window as unknown as { gateTookKeys: number };
    seen.gateTookKeys = 0;
    document.addEventListener("focusin", (e) => { if ((e.target as HTMLElement).classList.contains("gate-typing-buffer")) seen.gateTookKeys++; });
  });
  const words = " and the rest of this sentence goes right on after it without a jump";
  await context.setOffline(true);
  const typing = page.keyboard.type(words, { delay: 100 });
  await page.waitForTimeout(2000);
  await context.setOffline(false);
  await typing;
  await expect.poll(() => page.evaluate(() => (window as unknown as { gateTookKeys: number }).gateTookKeys)).toBeGreaterThan(0);
  await expect(editor(page)).toHaveText(`First line${words}`, { timeout: 15_000 });
});
