import { test, expect } from "@playwright/test";
import { phoneNotesHome, ready, seedNodes } from "./helpers";

for (const phone of [true, false]) {
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({ viewport: { width: phone ? 390 : 1280, height: 844 }, hasTouch: phone });
    for (const name of phone ? ["More actions"] : ["Sort", "Create"]) {
      test(`${name} closes when opening a draggable note`, async ({ page }) => {
        const token = `dismiss-${Date.now()}`;
        const ids = await seedNodes(page, 10, { title: (i) => `${token} ${i}`, token, concurrency: 1 });
        if (phone) await phoneNotesHome(page);
        else {
          await ready(page, `/?view=notes&node=${ids[0]}`);
          await expect(page.locator(".cm-content").first()).toContainText(`seeded node 0 (${token})`);
        }
        const sidebar = page.locator(".obsidian-sidebar:visible");
        const row = sidebar.locator(`[data-sb-id="${ids[8]}"] .obsidian-page-button`);
        await expect(row).toBeVisible();
        await row.scrollIntoViewIfNeeded();
        // A phone: the ⋯ of the list's own head.
        const trigger = phone ? sidebar.locator(".phone-page-head").getByRole("button", { name, exact: true }) : sidebar.getByRole("button", { name, exact: true });
        if (phone) await trigger.tap(); else await trigger.click();
        const popup = phone ? page.getByRole("menu", { name, exact: true }) : page.locator(name === "Create" ? ".create-sheet-popover" : ".sidebar-sort-menu");
        await expect(popup).toBeVisible();
        if (phone) await row.tap({ position: { x: 12, y: 15 } }); else await row.click({ position: { x: 12, y: 15 } });
        await expect(popup).toHaveCount(0);
        await expect(page).toHaveURL(new RegExp(ids[8]!));
      });
    }
  });
}
