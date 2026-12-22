// A finger that selects text in the note's preview keeps its selection. Android selects a word on a double tap as well as on a
// long press, and that double tap reaches the page as `dblclick`, which for a mouse means "edit here": the preview was replaced by
// the editor under the finger, the keyboard came up and the selection was gone. Headless Chromium does not
// draw the phone's own selection, so what is checked is that the text stays; the tap that lets a selection go is in
// src/test/overviewPreviewTouchSelect.test.tsx.
import { test, expect, devices } from "@playwright/test";
import { ready, switchNoteView, H } from "./helpers";

test.use({ ...devices["Pixel 5"] });

test("phone: a double tap on a word stays in the preview; a tap on blank space edits", async ({ page }) => {
  const title = `preview select ${Date.now()}`;
  const note = await (await page.request.post("/api/nodes", { ...H, data: { title, markdown: "alpha bravo charlie delta" } })).json() as { id: string };
  await ready(page, `/?view=notes&node=${note.id}`);
  await page.locator(".cm-content").first().waitFor();
  await switchNoteView(page, "preview");
  const text = page.locator(".obsidian-preview p", { hasText: "alpha bravo" });
  const editor = page.locator(".cm-content").filter({ visible: true });
  await expect(text).toBeVisible();
  const word = (await text.boundingBox())!;
  const article = (await page.locator(".obsidian-preview").boundingBox())!;
  const tapWord = () => page.touchscreen.tap(word.x + 20, word.y + word.height / 2);
  // blank space of the article itself: beside the text, in its own padding or under its last paragraph
  const blank = await page.evaluate(({ x, y, w, h }) => {
    for (let py = y + h - 4; py > y; py -= 4) for (let px = x + 4; px < x + w; px += 12) {
      if (document.elementFromPoint(px, py)?.classList.contains("obsidian-preview")) return { x: px, y: py };
    }
    return null;
  }, { x: article.x, y: article.y, w: article.width, h: article.height });
  expect(blank, "control: the preview has blank space to tap").not.toBeNull();

  await tapWord();
  await tapWord();
  // The switch to the editor came a frame or two after the second tap: it must not come at all.
  await page.waitForTimeout(500);
  await expect(text).toBeVisible();
  await expect(editor).toHaveCount(0);

  await page.touchscreen.tap(blank!.x, blank!.y);
  await expect(editor).toBeVisible();
});
