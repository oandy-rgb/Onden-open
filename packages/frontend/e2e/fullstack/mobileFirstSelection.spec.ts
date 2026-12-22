// The first long press on a note just opened (no caret in it yet) selects and focuses in one go, and the page hears of the selection only
// after the focus. The keyboard bar that comes up with the focus dispatched into the editor in between, and the editor put its own old
// caret over the selection. Headless Chromium has no long press: the browser's half (select, which focuses the editor) is done by the
// page here, after a touch press on the text; the order of events is the browser's own.
import { test, expect, devices } from "@playwright/test";
import { ready, H } from "./helpers";

test.use({ ...devices["Pixel 5"] });

test("phone: text selected by the first press on a note just opened stays selected", async ({ page }) => {
  const markdown = "first line\nalpha bravo\nlast line";
  const note = await (await page.request.post("/api/nodes", { ...H, data: { title: `first selection ${Date.now()}`, markdown } })).json() as { id: string };
  await ready(page, `/?view=notes&node=${note.id}`);
  const line = page.locator(".cm-line", { hasText: "alpha bravo" });
  await line.waitFor();
  expect(await page.evaluate(() => document.activeElement?.classList.contains("cm-content")), "control: the editor has no caret yet").toBe(false);
  await line.evaluate((el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }));
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    getSelection()!.setBaseAndExtent(text, 0, text, 5);
  });
  // the bar is up: what it dispatches on the way is behind us
  await expect(page.locator(".md-mobile-toolbar--selection")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("alpha");
});
