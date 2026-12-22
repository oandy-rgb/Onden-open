import { test, expect } from "@playwright/test";
import { H, ready, expectOfflineReady, expectOffline, expectPending, expectNoPending, expectOnline, openTodo, taskRow } from "./helpers";

test("a refused offline completion returns to To do when no change event follows", async ({ page, context, request }, info) => {
  const title = `Read chapter ${Date.now()}`;
  const created = await request.post("/api/nodes", { ...H, data: { title: "Reading plan", markdown: "" } });
  expect(created.ok()).toBe(true);
  const note = await created.json();
  try {
    const result = await request.post(`/api/nodes/${note.id}/tasks`, { ...H, data: { title } });
    expect(result.ok()).toBe(true);
    const task = await result.json();
    await ready(page, "/?view=tasks");
    await openTodo(page);
    const row = taskRow(page, title);
    const check = row.getByRole("checkbox");
    await expect(check).not.toBeChecked();
    await expectOfflineReady(page);
    await expectNoPending(page);
    const start = await page.evaluate(() => performance.timeOrigin);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    await check.click();
    await expect(check).toBeChecked();
    await expectPending(page);
    await expect(page.getByText(`"${title}" saved locally`, { exact: true })).toBeVisible();
    const sent: unknown[] = [];
    const reads: string[][] = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/sync/nodes") reads.push(req.postDataJSON().ids);
    });
    await page.route(`**/api/tasks/${task.id}`, route => {
      if (route.request().method() !== "PATCH") return route.continue();
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { error: "field_invalid" } });
    });
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => sent).toEqual([{ status: "done" }]);
    await expectOnline(page);
    await expectNoPending(page);
    await openTodo(page);
    const snapshot = await (await request.get("/api/bootstrap?bodies=none", H)).json();
    expect(snapshot.tasks.find((item: { id: string }) => item.id === task.id)).toMatchObject({ status: "todo" });
    await page.screenshot({ path: info.outputPath("task-after-refusal.png") });
    await expect(check).toBeVisible();
    await expect(check).not.toBeChecked();
    await expect(page.locator(".failed-write-recovery")).toHaveCount(0);
    expect(reads).toContainEqual([task.id]);
    expect(sent).toHaveLength(1);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  } finally {
    await context.setOffline(false);
    await request.delete(`/api/nodes/${note.id}`, H);
  }
});
