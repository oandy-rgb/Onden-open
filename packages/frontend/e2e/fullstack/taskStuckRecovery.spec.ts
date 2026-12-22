import { test, expect } from "@playwright/test";
import { H, ready, expectOfflineReady, expectOffline, expectNoPending, expectOnline, openTodo, pendingCount, taskRow } from "./helpers";

test("moving a stuck rename and tick to recovery keeps the title separate and restores the task", async ({ page, context, request }, info) => {
  const stamp = Date.now();
  const title = `Read chapter five ${stamp}`;
  const edited = `Read chapter six ${stamp}`;
  const created = await request.post("/api/nodes", { ...H, data: { title: "Reading plan", markdown: "" } });
  expect(created.ok()).toBe(true);
  const note = await created.json();
  try {
    const result = await request.post(`/api/nodes/${note.id}/tasks`, { ...H, data: { title } });
    expect(result.ok()).toBe(true);
    const task = await result.json();
    await ready(page, "/?view=tasks");
    await openTodo(page);
    const original = taskRow(page, title).getByRole("checkbox");
    await expect(original).not.toBeChecked();
    await expectOfflineReady(page);
    await expectNoPending(page);
    const start = await page.evaluate(() => performance.timeOrigin);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    await taskRow(page, title).getByRole("button", { name: `Edit ${title}` }).click();
    const input = page.getByRole("textbox", { name: "Task title" });
    await input.fill(edited);
    await input.press("Enter");
    await expect.poll(() => pendingCount(page)).toBe(1);
    await page.getByRole("button", { name: "Mark as done", exact: true }).click();
    await expect(taskRow(page, edited).getByRole("checkbox")).toBeChecked();
    await expect.poll(() => pendingCount(page)).toBe(2);

    const attempts: { key: string | undefined; body: unknown }[] = [];
    await page.route(`**/api/tasks/${task.id}`, route => {
      const req = route.request();
      if (req.method() !== "PATCH") return route.continue();
      attempts.push({ key: req.headers()["idempotency-key"], body: req.postDataJSON() });
      return route.fulfill({ status: 500, json: { error: "internal" } });
    });
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expectOnline(page);
    await page.locator(".user-chip").click();
    const dialog = page.locator(".account-dialog");
    // Use the real manual retry action instead of waiting for the retry backoff.
    const retry = dialog.getByRole("button", { name: /waiting to sync.*sync now/i });
    while (attempts.length < 8) {
      const before = attempts.length;
      await retry.click();
      await expect.poll(() => attempts.length).toBeGreaterThan(before);
    }
    const move = dialog.getByRole("button", { name: "Move to recovery" });
    await expect(move).toBeEnabled();
    const reads: string[][] = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/sync/nodes") reads.push(req.postDataJSON().ids);
    });
    const count = attempts.length;
    await move.click();
    await expect(move).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const cards = page.locator(".fwr-card");
    const rename = cards.filter({ hasText: edited });
    await expect(cards).toHaveCount(2);
    await expect(rename.getByRole("button", { name: "Copy to clipboard" })).toBeVisible();
    await expect(original).toBeVisible();
    await expect(original).not.toBeChecked();
    await page.screenshot({ path: info.outputPath("task-recovery.png") });
    await cards.filter({ hasText: "Nothing you typed" }).getByRole("button", { name: "Remove recovery copy" }).click();
    await expect(cards).toHaveCount(1);
    await expect(rename).toBeVisible();
    expect(reads).toContainEqual([task.id]);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts).toEqual(Array(count).fill({ key: attempts[0]?.key, body: { title: edited } }));

    await page.reload();
    await openTodo(page);
    await expect(cards).toHaveCount(1);
    await expect(rename.getByRole("button", { name: "Copy to clipboard" })).toBeVisible();
    await expect(original).toBeVisible();
    await expect(original).not.toBeChecked();
    await page.screenshot({ path: info.outputPath("task-recovery-reload.png") });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
    await rename.getByRole("button", { name: "Copy to clipboard" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(edited);
    const snapshot = await (await request.get("/api/bootstrap?bodies=none", H)).json();
    expect(snapshot.tasks.find((row: { id: string }) => row.id === task.id)).toMatchObject({ title, status: "todo" });
    expect(attempts).toHaveLength(count);
    await rename.getByRole("button", { name: "Remove recovery copy" }).click();
    await expect(cards).toHaveCount(0);
    await expectNoPending(page);
  } finally {
    await context.setOffline(false);
    await request.delete(`/api/nodes/${note.id}`, H);
  }
});
