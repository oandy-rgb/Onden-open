// The first long press on a note just opened (no caret in it yet) selects and focuses in one go, and the page hears of the selection only
// after the focus. The keyboard bar that comes up with the focus dispatched into the editor in between, and the editor put its own old
// caret over the selection. Headless Chromium has no long press: the browser's half (select, which focuses the editor) is done by the
// page here, after a touch press on the text; the order of events is the browser's own.
import { test, expect, devices } from "@playwright/test";
import { ready, H } from "./helpers";

test.use({ ...devices["Pixel 5"] });

test("phone: text selected by the first press on a note just opened stays selected, with its handles", async ({ page }) => {
  const markdown = "first line\nalpha bravo\nlast line";
  const note = await (await page.request.post("/api/nodes", { ...H, data: { title: `first selection ${Date.now()}`, markdown } })).json() as { id: string };
  await ready(page, `/?view=notes&node=${note.id}`);
  const line = page.locator(".cm-line", { hasText: "alpha bravo" });
  await line.waitFor();
  expect(await page.evaluate(() => document.activeElement?.classList.contains("cm-content")), "control: the editor has no caret yet").toBe(false);
  // A phone shows the two handles of a selection only while the selection is the browser's own: a page that writes it, even with the
  // same text, takes them away. What the app writes from here on is counted. A tap on a page's text (a note in the list) leaves a
  // caret there, which is what the editor knew of the selection when it got its first press.
  await page.evaluate(() => {
    const words = document.createTreeWalker(document.querySelector(".app-topbar, header, nav")!, NodeFilter.SHOW_TEXT).nextNode()!;
    getSelection()!.collapse(words, 0);
  });
  await page.waitForTimeout(100);
  await line.evaluate((el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }));
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    const write = Selection.prototype.setBaseAndExtent;
    const written: string[] = (window as unknown as { selectionWrites: string[] }).selectionWrites = [];
    for (const name of ["collapse", "extend", "setBaseAndExtent", "addRange", "removeAllRanges", "empty"] as const) {
      const own = Selection.prototype[name] as (...args: unknown[]) => void;
      Selection.prototype[name] = function (this: Selection, ...args: unknown[]) { written.push(name); own.apply(this, args); };
    }
    const selectByHand = (node: Node, from: number, to: number) => write.call(getSelection(), node, from, node, to);
    Object.assign(window, { selectByHand });
    selectByHand(text, 0, 5);
  });
  const writes = () => page.evaluate(() => (window as unknown as { selectionWrites: string[] }).selectionWrites);
  // the bar is up: what it dispatches on the way is behind us
  await expect(page.locator(".md-mobile-toolbar--selection")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("alpha");
  expect(await writes(), "the app wrote the selection: its handles are gone").toEqual([]);

  // A handle dragged to the end of the next word. CodeMirror leaves the page alone for a second after such a change, then catches up.
  await line.evaluate((el) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    (window as unknown as { selectByHand: (text: Node, from: number, to: number) => void }).selectByHand(text, 0, 11);
  });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("alpha bravo");
  expect(await writes(), "the app wrote the selection after a handle was dragged").toEqual([]);
});
