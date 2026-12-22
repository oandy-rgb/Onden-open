import { test, expect } from "@playwright/test";
import { H, ready, expectOfflineReady, expectOffline, expectPending, expectNoPending, expectOnline, openTodo, taskRow } from "../helpers";
import { FAULTS_TAG, journalEntryCount, setPageOffline, skipUnlessRequested, snapshotFingerprint } from "./faultKit";

test.beforeEach(skipUnlessRequested);

test("the original tab learns of a refused tick after another tab replays it and compacts", { tag: FAULTS_TAG }, async ({ page, context, request }, info) => {
  const title = `Read chapter ${Date.now()}`;
  const created = await request.post("/api/nodes", { ...H, data: { title: "Reading plan", markdown: "" } });
  expect(created.ok()).toBe(true);
  const note = await created.json();
  const peer = await context.newPage();
  try {
    const result = await request.post(`/api/nodes/${note.id}/tasks`, { ...H, data: { title } });
    expect(result.ok()).toBe(true);
    const task = await result.json();
    await ready(page, "/?view=tasks");
    await openTodo(page);
    const check = taskRow(page, title).getByRole("checkbox");
    await expect(check).not.toBeChecked();
    await expectOfflineReady(page);
    await expectNoPending(page);
    const start = await page.evaluate(() => performance.timeOrigin);
    await setPageOffline(page, true);
    await expectOffline(page);
    const before = await snapshotFingerprint(page);
    await check.click();
    await expect(check).toBeChecked();
    await expectPending(page);
    // Only the first tab is offline. Wait for its edit in the shared snapshot before the peer starts.
    await expect.poll(async () => await journalEntryCount(page) === 0 && await snapshotFingerprint(page) !== before,
      { timeout: 30_000, message: "the original tab stored its queued tick" }).toBe(true);

    const sent: unknown[] = [];
    await context.route(`**/api/tasks/${task.id}`, route => {
      const req = route.request();
      if (req.method() !== "PATCH") return route.continue();
      sent.push({ peer: req.frame().page() === peer, body: req.postDataJSON() });
      return route.fulfill({ status: 422, json: { error: "field_invalid" } });
    });
    const stored = await snapshotFingerprint(page);
    const peerRead = peer.waitForResponse(response => new URL(response.url()).pathname === "/api/sync/nodes"
      && response.request().postDataJSON().ids.includes(task.id));
    const reads: string[][] = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/sync/nodes") reads.push(req.postDataJSON().ids);
    });
    await ready(peer, "/?view=tasks");
    await expect.poll(() => sent).toEqual([{ peer: true, body: { status: "done" } }]);
    const projection = await (await peerRead).json();
    expect(projection.tasks).toContainEqual(expect.objectContaining({ id: task.id, status: "todo" }));
    await openTodo(peer);
    await expectNoPending(peer);
    await expect(taskRow(peer, title).getByRole("checkbox")).not.toBeChecked();
    // The refusal has no event. The original tab must catch up after the peer already compacted the correction.
    await expect.poll(async () => await journalEntryCount(peer) === 0 && await snapshotFingerprint(peer) !== stored,
      { timeout: 30_000, message: "the peer stored the corrected task and compacted the journal" }).toBe(true);
    await expectOffline(page);
    await expect(check).toBeChecked();

    await peer.screenshot({ path: info.outputPath("peer-after-refusal.png") });
    await setPageOffline(page, false);
    await expectOnline(page);
    await expectNoPending(page);
    await openTodo(page);
    await expect(check).toBeVisible();
    await expect(check).not.toBeChecked();
    expect(reads).toContainEqual([task.id]);
    expect(sent).toHaveLength(1);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
    await page.screenshot({ path: info.outputPath("original-tab.png") });
  } finally {
    await peer.close();
    await request.delete(`/api/nodes/${note.id}`, H);
  }
});
