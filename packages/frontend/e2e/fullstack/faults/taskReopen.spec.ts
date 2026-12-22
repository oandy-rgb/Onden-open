import { test, expect } from "@playwright/test";
import { H, ready, expectOfflineReady, expectOffline, pendingCount, expectNoPending, expectOnline, openTodo, taskRow } from "../helpers";
import { FAULTS_TAG, journalEntryCount, setPageOffline, skipUnlessRequested, snapshotFingerprint } from "./faultKit";

test.beforeEach(skipUnlessRequested);

for (const copy of ["snapshot and journal", "journal only", "lost reply and later rename"]) test(`reopening with ${copy} shows the queued task name while its replay is waiting`, { tag: FAULTS_TAG }, async ({ page, context, request }, info) => {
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
    await expect(taskRow(page, title)).toBeVisible();
    await expectOfflineReady(page);
    await expectNoPending(page);
    await setPageOffline(page, true);
    await expectOffline(page);
    await taskRow(page, title).getByRole("button", { name: `Edit ${title}` }).click();
    const input = page.getByRole("textbox", { name: "Task title" });
    await input.fill(edited);
    await expect.poll(() => snapshotFingerprint(page), { timeout: 30_000 }).toMatch(/:\d+:\d+/);
    const before = await snapshotFingerprint(page);
    expect(await journalEntryCount(page)).toBe(0);
    const worker = page.workers().find(w => /localDbWorker/.test(w.url()));
    expect(worker).toBeTruthy();
    await input.press("Enter");
    await expect.poll(() => pendingCount(page)).toBe(1);
    // Stop the worker before pagehide can flush the edited row over the older snapshot.
    await worker!.evaluate(() => self.close()).catch(() => {});
    expect(await journalEntryCount(page)).toBeGreaterThan(0);
    expect(await snapshotFingerprint(page)).toBe(before);
    const lost = copy === "lost reply and later rename";
    const latest = lost ? `Read chapter seven ${stamp}` : edited;
    if (lost) {
      // Deliver exactly the journaled change without giving the offline tab its reply.
      const key = await page.evaluate(() => new Promise<string>((resolve, reject) => {
        const open = indexedDB.open("onden-journal");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const entries = db.transaction("entries").objectStore("entries").getAll();
          entries.onsuccess = () => { db.close(); resolve(entries.result.find(e => e.op.t === "pw.put")?.op.row.idem_key); };
          entries.onerror = () => { db.close(); reject(entries.error); };
        };
      }));
      expect(key).toBeTruthy();
      const path = `/api/tasks/${task.id}`;
      expect((await request.patch(path, { headers: { ...H.headers, "idempotency-key": key }, data: { title: edited } })).ok()).toBe(true);
      expect((await request.patch(path, { ...H, data: { title: latest } })).ok()).toBe(true);
    }
    if (copy !== "snapshot and journal") {
      // Simulate a first snapshot that never landed. Only this isolated test
      // context loses its snapshot database. The committed journal stays intact.
      await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const drop = indexedDB.deleteDatabase("onden-storage");
        drop.onerror = () => reject(drop.error);
        drop.onsuccess = () => resolve();
      }));
      expect(await snapshotFingerprint(page)).toBe("none");
      expect(await journalEntryCount(page)).toBeGreaterThan(0);
    }
    await page.close();

    const reopened = await context.newPage();
    let deliver = false;
    const attempts: { body: unknown; key: string | undefined }[] = [];
    await reopened.route(`**/api/tasks/${task.id}`, route => {
      const req = route.request();
      if (req.method() !== "PATCH") return route.continue();
      attempts.push({ body: req.postDataJSON(), key: req.headers()["idempotency-key"] });
      return deliver ? route.continue() : route.fulfill({ status: 500, json: { error: "internal" } });
    });
    await ready(reopened, "/?view=tasks");
    await openTodo(reopened);
    await expect.poll(() => attempts.length).toBeGreaterThan(0);
    const serverTask = async () => {
      const snapshot = await (await request.get("/api/bootstrap?bodies=none", H)).json();
      return snapshot.tasks.find((row: { id: string }) => row.id === task.id);
    };
    expect(await serverTask()).toMatchObject({ title: lost ? latest : title, status: "todo" });
    await expect.poll(() => pendingCount(reopened)).toBe(1);
    const current = taskRow(reopened, edited);
    await expect(current).toBeVisible();
    await expect(current.getByRole("checkbox")).not.toBeChecked();
    await expect(taskRow(reopened, title)).toHaveCount(0);
    await reopened.screenshot({ path: info.outputPath("rename-pending.png") });
    await setPageOffline(reopened, true);
    await expectOffline(reopened);
    const saved = reopened.waitForResponse(r => new URL(r.url()).pathname === `/api/tasks/${task.id}` && r.ok());
    deliver = true;
    await setPageOffline(reopened, false);
    expect(await (await saved).json()).toMatchObject(lost ? { deduped: true } : { id: task.id, title: edited, status: "todo" });
    await expectOnline(reopened);
    await expectNoPending(reopened);
    await expect(taskRow(reopened, latest)).toBeVisible();
    expect(await serverTask()).toMatchObject({ title: latest, status: "todo" });
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts).toEqual(Array(attempts.length).fill({ body: { title: edited }, key: attempts[0]?.key }));
    await reopened.screenshot({ path: info.outputPath("rename-saved.png") });
  } finally {
    await request.delete(`/api/nodes/${note.id}`, H);
  }
});
