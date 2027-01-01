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

// The check when the app opens: a person clicks the text and types before it is done. The click lands on the cover, so the
// note is found by where it is drawn; on both widths, as the workspace's wrapper has no box of its own while not split.
for (const width of [1280, 390]) {
  test(`typing after a click while the app is still opening goes into the note, ${width} wide`, async ({ page, request }) => {
    const res = await request.post("/api/nodes", { ...H, data: { title: `Opening ${randomUUID().slice(0, 8)}`, markdown: "First line" } });
    expect(res.ok(), `create: ${res.status()}`).toBeTruthy();
    const id = (await res.json() as { id: string }).id;
    await page.setViewportSize({ width, height: 800 });
    await ready(page, `/?view=notes&node=${id}`);
    await expect(editor(page)).toHaveText("First line");
    // a device that has its copy: one that fills it on this opening has nothing to check, and no cover
    await expectOfflineReady(page);
    // the check of who may read what waits for this answer, so the cover is up long enough to click and type
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route("**/api/sync/membership/digest**", async (route) => { await held; await route.continue(); });
    await page.reload({ waitUntil: "commit" });
    await expect(page.locator(".membership-gate")).toBeVisible();
    await expect(editor(page)).toHaveText("First line");
    const line = (await editor(page).locator(".cm-line").first().boundingBox())!;
    await page.mouse.click(line.x + line.width - 4, line.y + line.height / 2);
    await expect(page.locator(".gate-typing-buffer")).toBeFocused();
    await page.keyboard.type(" kept");
    release();
    await expect(page.locator(".membership-gate")).toBeHidden();
    await expect(editor(page)).toHaveText("First line kept");
    await expect.poll(async () => (await (await request.get(`/api/nodes/${id}`, H)).json() as { markdown: string }).markdown).toContain("First line kept");
  });
}
