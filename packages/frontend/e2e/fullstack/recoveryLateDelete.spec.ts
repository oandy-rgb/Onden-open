import { test, expect } from "@playwright/test";
import { BASE, H, ready, expectOfflineReady, expectOffline, expectPending, expectNoPending, openTodo, taskRow } from "./helpers";

test("a late deletion offers to keep the offline draft and its task exactly once", async ({ page, context, browser }, info) => {
  const title = `Reading assignment ${Date.now()}`;
  const created = await page.request.post("/api/nodes", { ...H, data: { title: "Lecture", markdown: "Reading" } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const other = await browser.newContext({ baseURL: BASE, storageState: await context.storageState() });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let recovered = "";
  try {
    await ready(page, `/?view=notes&node=${id}`);
    await expectOfflineReady(page);
    await expectNoPending(page);
    const start = await page.evaluate(() => performance.timeOrigin);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(`\n- [ ] ${title} {task}\n`);
    await expectPending(page);
    expect((await other.request.delete(`/api/nodes/${id}`, H)).ok()).toBe(true);

    // The replay reaches the real server before the reader learns about the deletion.
    await page.route(url => url.pathname === "/api/sync" || url.pathname === "/api/bootstrap", async route => {
      await held;
      await route.continue();
    });
    const refused = page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/nodes/${id}`);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    expect((await refused).ok()).toBe(false);
    const card = page.locator(".failed-write-recovery .fwr-card").filter({ hasText: title });
    await expect(card).toBeVisible();
    const keep = card.getByRole("button", { name: "Keep as a new note" });
    await expect(keep).toHaveCount(0);
    release();
    await expect(page.locator(".cm-content").filter({ hasText: title })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("late-delete.png") });
    await expect(keep).toBeVisible();

    const saved = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/nodes"
      && !!r.request().postData()?.includes(title));
    await keep.dblclick();
    const response = await saved;
    expect(response.ok()).toBe(true);
    const note = await response.json();
    recovered = note.id;
    expect(recovered).not.toBe(id);
    expect(note.saved_tasks.rows).toEqual([expect.objectContaining({ title, node_id: recovered })]);
    await expect(card).toHaveCount(0);
    await expectNoPending(page);
    await page.locator(".app-primary-nav").getByRole("button", { name: "Schedule", exact: true }).click();
    await openTodo(page);
    await expect(taskRow(page, title)).toBeVisible();
    await page.screenshot({ path: info.outputPath("saved-tasks.png") });
    const snapshot = await (await other.request.get("/api/bootstrap", H)).json();
    expect(snapshot.nodes.filter((row: { markdown?: string }) => row.markdown?.includes(title)))
      .toEqual([expect.objectContaining({ id: recovered })]);
    expect(snapshot.tasks.filter((row: { title: string }) => row.title === title))
      .toEqual([expect.objectContaining({ id: note.saved_tasks.rows[0].id, node_id: recovered })]);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  } finally {
    release();
    await context.setOffline(false);
    if (recovered) await other.request.delete(`/api/nodes/${recovered}`, H);
    await other.close();
  }
});
