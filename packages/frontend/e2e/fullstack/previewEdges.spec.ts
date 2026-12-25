import { expect } from "@playwright/test";
import { test } from "./siteFixture";
import { ready, switchNoteView } from "./helpers";

// The note preview draws list numbers and a link's focus ring outside the text's left edge. Both must stay inside what is
// actually visible there: the nearest boxes that clip, not the box that happens to scroll. No formula in the note: the
// blocks that hold one have room of their own (siteInlineMath.spec.ts).
const NOTE = [
  "plain paragraph, for where text starts.",
  "[lead-link](https://example.com/) opens this paragraph.",
  "- [item-link](https://example.com/) opens this item",
  "998. first\n999. second\n1000. third",
].join("\n\n");

test("the app preview cuts neither a long list number nor the focus ring of a link that starts a line", async ({ page, makeSiteNote }) => {
  const note = await makeSiteNote(`PreviewEdges${Date.now()}`, NOTE);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await ready(page, `/?view=notes&node=${note.id}`);
    await switchNoteView(page, "preview");
    const preview = page.locator(".note-document .obsidian-preview").first();
    await expect(preview.getByText("lead-link")).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    // How far left of each thing the nearest clipping edge is (negative: cut off).
    const room = () => preview.evaluate((root) => {
      const visibleLeft = (el: Element) => {
        let left = 0;
        for (let up = el.parentElement; up; up = up.parentElement) {
          if (getComputedStyle(up).overflowX !== "visible") left = Math.max(left, up.getBoundingClientRect().left + up.clientLeft);
        }
        return left;
      };
      const numbers = [...root.querySelectorAll("ol > li")].map((li, i) => {
        // The marker has no box of its own to ask: the same text in the item's font, digits as wide as a marker's.
        const probe = document.createElement("span");
        probe.textContent = `${998 + i}. `;
        probe.style.cssText = "position:absolute;white-space:pre;font-variant-numeric:tabular-nums";
        li.append(probe);
        const marker = probe.getBoundingClientRect().width;
        probe.remove();
        return li.getBoundingClientRect().left - marker - visibleLeft(li);
      });
      const focused = document.activeElement!;
      const style = getComputedStyle(focused);
      const ring = focused.tagName === "A" ? parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset) : null;
      return { numbers, ring, link: ring === null ? null : focused.getBoundingClientRect().left - ring - visibleLeft(focused) };
    });
    for (const text of ["lead-link", "item-link"]) {
      // A key first, so the focus is a keyboard's and draws its ring.
      await page.keyboard.press("Shift");
      await preview.getByRole("link", { name: text }).focus();
      const found = await room();
      expect(found.ring, `${text} at ${width} has a focus ring`).toBeGreaterThan(0);
      expect.soft(found.link, `${text} focus ring at ${width}`).toBeGreaterThanOrEqual(-0.5);
    }
    const { numbers } = await room();
    expect(numbers).toHaveLength(3);
    for (const [i, left] of numbers.entries()) expect.soft(left, `number ${998 + i} at ${width}`).toBeGreaterThanOrEqual(-0.5);
  }
});
