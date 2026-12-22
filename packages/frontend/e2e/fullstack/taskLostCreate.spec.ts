import { test, expect } from "@playwright/test";
import { H, ensureInbox, expectNoPending, expectOffline, expectOfflineReady, expectOnline, expectPending, openQuickCapture, openTodo, ready, saveQuickCapture, taskRow } from "./helpers";

test("offline create with a lost receipt recovers exactly one task from sync", async ({ page, context }) => {
  const title = `Lost assignment ${Date.now()}`;
  const body = `Lecture notes\n- [ ] ${title} {task}`;
  await ensureInbox(page);
  await ready(page, "/?view=tasks");
  await openTodo(page);
  await expectOfflineReady(page);
  const start = await page.evaluate(() => performance.timeOrigin);
  const attempts: Array<{ key: string; body: string }> = [];
  let noteId = "";
  let taskId = "";
  let position = "";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    await openQuickCapture(page);
    await page.locator(".quick-capture-textarea").fill(body);
    await saveQuickCapture(page);
    await expectPending(page);
    await expect(taskRow(page, title)).toHaveCount(0);

    // Let the real server commit the first attempt, then lose only its response.
    await page.route("**/api/nodes", async route => {
      const request = route.request();
      const data = request.postData() ?? "";
      if (request.method() !== "POST" || !data.includes(title)) return route.continue();
      attempts.push({ key: request.headers()["idempotency-key"] ?? "", body: data });
      if (attempts.length > 1) return route.continue();
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      position = committed.headers()["x-onden-event-position"] ?? "";
      expect(position).toMatch(/^[1-9]\d*$/);
      const saved = await committed.json();
      noteId = saved.id;
      expect(saved.saved_tasks.rows).toEqual([expect.objectContaining({ id: expect.any(String), title, node_id: noteId })]);
      taskId = saved.saved_tasks.rows[0].id;
      await route.abort("failed");
    });
    await page.route(url => url.pathname === "/api/sync" || url.pathname === "/api/bootstrap", async route => {
      await held;
      await route.continue();
    });
    const retry = page.waitForResponse(response => new URL(response.url()).pathname === "/api/nodes"
      && response.request().method() === "POST" && !!response.request().postData()?.includes(title));
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const receipt = await retry;
    expect(receipt.status()).toBe(200);
    expect(await receipt.json()).toEqual({ deduped: true });
    expect(receipt.headers()["x-onden-event-position"]).toBe(position);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.key).toBeTruthy();
    expect(attempts[1]).toEqual(attempts[0]);
    expect(JSON.parse(attempts[0]!.body)).toMatchObject({ id: noteId, return_tasks: true, markdown: body });
    await expectNoPending(page);
    await expect(taskRow(page, title)).toHaveCount(0);

    const delta = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sync");
    release();
    const sync = await delta;
    expect(BigInt(sync.request().postDataJSON().since)).toBeLessThan(BigInt(position));
    expect((await sync.json()).tasks.upsert).toContainEqual(expect.objectContaining({ id: taskId, title, node_id: noteId }));
    await expectOnline(page);
    await expectNoPending(page);
    await expect(taskRow(page, title)).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
    expect(attempts).toHaveLength(2);
    const snapshot = await (await page.request.get("/api/bootstrap?bodies=none", H)).json();
    expect(snapshot.tasks.filter((row: { title: string }) => row.title === title))
      .toEqual([expect.objectContaining({ id: taskId, node_id: noteId })]);
  } finally {
    release();
    await context.setOffline(false);
    if (noteId) await page.request.delete(`/api/nodes/${noteId}`, H);
  }
});
