import { test, expect } from "@playwright/test";
import { H, ready, openInfoFunctions, expectOfflineReady, expectOffline, pendingCount, expectNoPending, expectOnline } from "../helpers";
import { FAULTS_TAG, setPageOffline, skipUnlessRequested } from "./faultKit";

test.beforeEach(skipUnlessRequested);

test("a refused tick leaves the next queued line checked through another device's deadline edit", { tag: FAULTS_TAG }, async ({ page, request }, info) => {
  const markdown = "- [ ] Read {task}\n- [ ] Write {task}";
  const created = await request.post("/api/nodes", { ...H, data: { title: "Reading plan", markdown, return_tasks: true } });
  expect(created.ok()).toBe(true);
  const note = await created.json();
  try {
    const tasks: { id: string; title: string }[] = note.saved_tasks.rows;
    expect(tasks).toHaveLength(2);
    const read = tasks.find(row => row.title === "Read")!;
    const write = tasks.find(row => row.title === "Write")!;
    await ready(page, `/?view=notes&node=${note.id}`);
    const box = (title: string) => page.locator(".cm-line", { hasText: title }).locator(".cm-task-box");
    await expect(box("Read")).not.toBeChecked();
    await expect(box("Write")).not.toBeChecked();
    await openInfoFunctions(page);
    const count = page.locator(".info-fn-head", { hasText: "Tasks" }).locator(".info-fn-count");
    await expect(count).toHaveText("2");
    await expectOfflineReady(page);
    await expectNoPending(page);
    const start = await page.evaluate(() => performance.timeOrigin);
    await setPageOffline(page, true);
    await expectOffline(page);
    await box("Read").click();
    await expect.poll(() => pendingCount(page)).toBe(1);
    await box("Write").click();
    await expect.poll(() => pendingCount(page)).toBe(2);
    await expect(box("Read")).toBeChecked();
    await expect(box("Write")).toBeChecked();

    // This API client stays online while the page queues both ticks.
    const deadline = "2028-02-15";
    const remote = await request.patch(`/api/tasks/${write.id}`, { ...H, data: { deadline } });
    expect(await remote.json()).toMatchObject({ status: "todo", deadline });
    let deliver = false;
    const sent: string[] = [];
    const keys: (string | undefined)[] = [];
    await page.route(`**/api/tasks/${read.id}`, route => {
      if (route.request().method() !== "PATCH") return route.continue();
      sent.push("read");
      return route.fulfill({ status: 422, json: { error: "field_invalid" } });
    });
    await page.route(`**/api/tasks/${write.id}`, route => {
      if (route.request().method() !== "PATCH") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      sent.push("write");
      return deliver ? route.continue() : route.fulfill({ status: 500, json: { error: "internal" } });
    });
    // The queued line may be confirmed by an event or by the targeted read.
    const deadlineSync = (status: string) => page.waitForResponse(async response => {
      const path = new URL(response.url()).pathname;
      if (!response.ok() || (path !== "/api/sync" && path !== "/api/sync/nodes")) return false;
      const body = await response.json();
      const rows = path === "/api/sync" ? body.tasks.upsert : body.tasks;
      return rows.some((row: { id: string; status: string; deadline: string }) =>
        row.id === write.id && row.status === status && row.deadline === deadline);
    });
    const edited = deadlineSync("todo");
    const readBack = page.waitForResponse(r => new URL(r.url()).pathname === "/api/sync/nodes"
      && r.request().postDataJSON().ids.includes(read.id));
    await setPageOffline(page, false);
    await expectOnline(page);
    await expect.poll(() => sent.slice(0, 2)).toEqual(["read", "write"]);
    expect((await (await readBack).json()).tasks).toContainEqual(expect.objectContaining({ id: read.id, status: "todo" }));
    expect(new URL((await edited).url()).pathname).toBe("/api/sync");
    await expect.poll(() => pendingCount(page)).toBe(1);
    await expect(box("Read")).toBeVisible();
    await expect(box("Read")).not.toBeChecked();
    await expect(box("Write")).toBeChecked();
    await expect(count).toHaveText("1");
    await page.screenshot({ path: info.outputPath("sibling-pending.png") });

    await setPageOffline(page, true);
    await expectOffline(page);
    const saved = page.waitForResponse(r => new URL(r.url()).pathname === `/api/tasks/${write.id}` && r.ok());
    const synced = deadlineSync("done");
    deliver = true;
    await setPageOffline(page, false);
    expect(await (await saved).json()).toMatchObject({ id: write.id, status: "done", deadline });
    await synced;
    await expectOnline(page);
    await expectNoPending(page);
    const snapshot = await (await request.get("/api/bootstrap?bodies=none", H)).json();
    expect(snapshot.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: read.id, status: "todo" }),
      expect.objectContaining({ id: write.id, status: "done", deadline }),
    ]));
    expect(sent.filter(task => task === "read")).toHaveLength(1);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    await expect(box("Read")).not.toBeChecked();
    await expect(box("Write")).toBeChecked();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
    await expect(count).toHaveText("1");
    await page.screenshot({ path: info.outputPath("sibling-saved.png") });
  } finally {
    await request.delete(`/api/nodes/${note.id}`, H);
  }
});
