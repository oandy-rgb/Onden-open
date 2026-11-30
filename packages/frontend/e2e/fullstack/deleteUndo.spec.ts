import { test, expect } from "@playwright/test";
import { ready, seedNodes } from "./helpers";

// REGRESSION [delete-undo] — deleting a node shows a toast with an Undo button;
// tapping it must POST /undelete and bring the node back. User reports the Undo
// button "does nothing" on the phone — reproduce the click path deterministically.

test("delete toast Undo restores the node", async ({ page }) => {
  const undeleteCalls: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/nodes\/[^/]+\/undelete/.test(r.url())) undeleteCalls.push(r.url());
  });

  const token = `delundo-${Date.now()}`;
  const [nodeId] = await seedNodes(page, 1, { token, title: () => `${token} note` });
  await ready(page, `/?view=notes&node=${nodeId}`);
  await expect(page.locator(".obsidian-title-input")).toHaveValue(`${token} note`);

  // Delete from the opened note's action menu. API-seeded nodes need not have
  // reached the sidebar's local search index before this user path is ready.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();

  // Toast with the Undo action appears.
  const undo = page.locator(".toast-action");
  await expect(undo).toBeVisible({ timeout: 10_000 });
  await undo.click();

  // The undelete endpoint must have been hit, and the node must come back.
  await expect.poll(() => undeleteCalls.length, { timeout: 10_000 }).toBeGreaterThan(0);

  // Server truth: the node is no longer soft-deleted.
  await expect.poll(async () => {
    const r = await page.request.get("/api/bootstrap?bodies=none");
    const b = await r.json();
    return (b.nodes as Array<{ title: string }>).some((n) => n.title === `${token} note`);
  }, { timeout: 10_000 }).toBe(true);
});

// REGRESSION [delete-unsaved-edit] (random sync e2e 2026-11-23, "a line deleted on purpose is back"): an edit the
// autosave has not sent yet (it waits 1.5 s) and then, inside that wait, the note is deleted. The delete took the note
// out of the page at once, the edit then had no note to go to and was never sent, and Undo brought the note back as
// last saved: the line the person had removed was there again. The fixed order: the note's edit goes first, then the
// delete, so Undo gives back the note as it was left. Unit: src/test/deleteSendsUnsavedEdit.test.tsx.
test("delete right after an edit, then Undo: the note comes back with that edit", { tag: "@critical" }, async ({ page }) => {
  const token = `delunsaved-${Date.now()}`;
  const line = `${token}-line`;
  const [nodeId] = await seedNodes(page, 1, { token, title: () => `${token} note`, markdown: () => "first line" });
  const serverBody = async () => {
    const r = await page.request.get(`/api/nodes/${nodeId}`);
    return r.ok() ? ((await r.json()).markdown as string) : null;
  };
  await ready(page, `/?view=notes&node=${nodeId}`);
  const editor = page.locator(".cm-content").first();
  await expect(editor).toContainText("first line");

  // A line typed and saved: the server has it.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(line);
  await expect.poll(serverBody, { timeout: 15_000 }).toContain(line);

  // Removed again, and the note deleted at once (well inside the autosave's wait).
  await page.locator(".cm-line", { hasText: line }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(editor).not.toContainText(line);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();

  const undo = page.locator(".toast-action");
  await expect(undo).toBeVisible({ timeout: 10_000 });
  await undo.click();

  // Back, without the removed line.
  await expect.poll(serverBody, { timeout: 15_000 }).toBe("first line");
});
