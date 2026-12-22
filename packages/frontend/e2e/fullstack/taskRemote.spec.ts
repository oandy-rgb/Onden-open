import { test, expect, type Locator, type Page } from "@playwright/test";
import { BASE, H, closeSideBySide, pendingCount, expectNoPending, expectOffline, expectOfflineReady, expectOnline, expectPending, openInfoFunctions, openTodo, ready, taskRow } from "./helpers";

function taskSave(page: Page, id: string, title: string) {
  return page.waitForResponse(r => new URL(r.url()).pathname === `/api/nodes/${id}`
    && r.request().method() === "PATCH" && !!r.request().postData()?.includes(title));
}

// A reconnect hides task rows until membership is confirmed. Observe what the
// real local copy accepted while the ordinary sync response is still held.
// Only pass task ids back to the test, without changing the worker's reply.
async function observeReplay(page: Page) {
  const applied = await page.evaluateHandle(() => {
    const ids = new Set<string>();
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(post, worker, args) {
        const request = args[0];
        if (request?.op === "applySync" && request.args[0]?.last_event_id === 0) {
          const receive = ({ data }: MessageEvent) => {
            if (data.id !== request.id) return;
            worker.removeEventListener("message", receive);
            if (data.ok) for (const row of data.result.tasks.upsert) ids.add(row.id);
          };
          worker.addEventListener("message", receive);
        }
        return Reflect.apply(post, worker, args);
      },
    });
    return ids;
  });
  return async (ids: string[], tasks: Locator) => {
    await expect.poll(() => applied.evaluate((seen, wanted) => wanted.every(id => seen.has(id)), ids)).toBe(true);
    await expect(page.locator(".membership-gate")).toBeVisible();
    await expect(tasks.locator(".info-fn-count")).toHaveCount(0);
  };
}

// Same account, separate storage and streams. Only the editor receives saved_tasks.
// The agenda must see the result even if its connection was down during the write.
test("the open agenda receives another browser's saved task lines, including a missed save on reconnect", async ({ page, browser }) => {
  const stamp = Date.now();
  const first = `Live assignment ${stamp}`;
  const second = `Missed assignment ${stamp}`;
  const created = await page.request.post("/api/nodes", { ...H, data: { title: `Lecture ${stamp}`, markdown: "Notes" } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const other = await browser.newContext({ baseURL: BASE, storageState: await page.context().storageState() });
  try {
    const agenda = await other.newPage();
    await ready(agenda, "/?view=tasks");
    await openTodo(agenda);
    const start = await agenda.evaluate(() => performance.timeOrigin);
    await ready(page, `/?view=notes&node=${id}`);
    const editor = page.locator(".cm-content");
    const append = async (title: string) => {
      const saved = taskSave(page, id, title);
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(`\n- [ ] ${title} {task}\n`);
      const response = await saved;
      expect(response.ok()).toBe(true);
      expect((await response.json()).saved_tasks.rows).toEqual(expect.arrayContaining([expect.objectContaining({ title })]));
      await expectNoPending(page);
    };
    await append(first);
    await expect(taskRow(agenda, first)).toBeVisible();
    await expectOfflineReady(agenda);
    await other.setOffline(true);
    await agenda.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(agenda);
    await append(second);
    await expect(taskRow(agenda, second)).toHaveCount(0);
    await other.setOffline(false);
    await agenda.evaluate(() => window.dispatchEvent(new Event("online")));
    await expectOnline(agenda);
    await expect(taskRow(agenda, second)).toBeVisible();
    await expect(taskRow(agenda, first)).toBeVisible();
    expect(await agenda.evaluate(() => performance.timeOrigin)).toBe(start);
  } finally {
    await other.close();
    await page.request.delete(`/api/nodes/${id}`, H);
  }
});

// The writer gets the accepted task rows in the replayed PATCH. Hold both
// ordinary sources of task rows until the local copy has taken that answer.
test("the local copy accepts the replayed task before sync and shows it after membership is checked", async ({ page, context }) => {
  const stamp = Date.now();
  const title = `Offline assignment ${stamp}`;
  const created = await page.request.post("/api/nodes", { ...H, data: { title: `Offline lecture ${stamp}`, markdown: "Notes" } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await ready(page, `/?view=notes&node=${id}`);
    const start = await page.evaluate(() => performance.timeOrigin);
    const editor = page.locator(".cm-content");
    await expect(editor).toContainText("Notes");
    await openInfoFunctions(page);
    await expect(page.locator(".info-fn")).toBeVisible();
    const tasks = page.locator(".info-fn-head").filter({ has: page.locator(".info-fn-name", { hasText: "Tasks" }) });
    await expect(tasks).toHaveCount(0);
    await expectOfflineReady(page);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(`\n- [ ] ${title} {task}\n`);
    await expectPending(page);
    const status = page.locator(".info-fn-sync");
    await expect(status).toContainText("Offline");
    await expect(tasks).toHaveCount(0);

    let syncing = false;
    const expectApplied = await observeReplay(page);
    await page.route(url => url.pathname === "/api/sync" || url.pathname === "/api/bootstrap", async route => {
      syncing = true;
      await held;
      await route.continue();
    });
    const replay = taskSave(page, id, title);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const response = await replay;
    expect(response.ok()).toBe(true);
    const { rows } = (await response.json()).saved_tasks;
    expect(rows).toEqual([expect.objectContaining({ id: expect.any(String), title, node_id: id })]);
    await expect.poll(() => syncing).toBe(true);
    await expectApplied([rows[0].id], tasks);
    release();
    await expectOnline(page);
    await expectNoPending(page);
    await expect(tasks.locator(".info-fn-count")).toHaveText("1");
    await expect(status).toHaveCount(0);
    await tasks.click();
    await expect(page.locator(".info-fn-detail").filter({ hasText: title })).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  } finally {
    release();
    await context.setOffline(false);
    await page.request.delete(`/api/nodes/${id}`, H);
  }
});

// The left and right editors share one queue and one inspector. A later save
// in another note must not replace the first note's task or its receipt.
test("two offline notes keep their own tasks on replay, pane swap and reload", async ({ page, context, request }, info) => {
  await page.setViewportSize({ width: 1600, height: 920 });
  const stamp = Date.now();
  const ids: string[] = [];
  const create = async (side: string) => {
    const body = `Lesson ${side} ${stamp}`;
    const title = `Homework ${side} ${stamp}`;
    const created = await request.post("/api/nodes", { ...H, data: { title: body, markdown: body } });
    expect(created.ok()).toBe(true);
    const { id } = await created.json() as { id: string };
    ids.push(id);
    return { id, title, body, line: `- [ ] ${title} {task}` };
  };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const a = await create("A"), b = await create("B");
    await ready(page, `/?view=notes&lens=editor&node=${a.id}&right=note:${b.id}:content`);
    const editor = (note: typeof a) => page.locator(".note-document .cm-content[contenteditable=true]").filter({ hasText: note.body });
    const panel = (note: typeof a) => page.locator(`.info-panel[data-note-id="${note.id}"]`);
    const tasks = (note: typeof a) => panel(note).locator(".info-fn-head").filter({ has: page.locator(".info-fn-name", { hasText: "Tasks" }) });
    const focus = async (note: typeof a) => {
      await editor(note).click();
      await openInfoFunctions(page);
      await expect(panel(note).locator(".info-fn")).toBeVisible();
    };
    await expect(editor(b)).toBeVisible();
    await focus(a);
    await expectOfflineReady(page);
    await expectNoPending(page);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(page);
    for (const [index, note] of [a, b].entries()) {
      await focus(note);
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(`\n${note.line}\n`);
      await expect.poll(() => pendingCount(page)).toBe(index + 1);
      await expect(panel(note).locator(".info-fn-sync")).toContainText("Offline");
      await expect(tasks(note)).toHaveCount(0);
      expect((await (await request.get(`/api/nodes/${note.id}`)).json()).markdown).toBe(note.body);
    }
    await page.screenshot({ path: info.outputPath("both-pending.png") });

    // A reconnect hides task rows until membership is confirmed: hold that check, and see what the local copy
    // accepted from each note's replay meanwhile.
    const expectApplied = await observeReplay(page);
    await page.route(url => url.pathname === "/api/sync" || url.pathname === "/api/bootstrap", async route => {
      await held;
      await route.continue();
    });
    const replies = Promise.all([a, b].map(note => taskSave(page, note.id, note.title)));
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const receipts = await Promise.all((await replies).map(async (response, i) => {
      const note = [a, b][i]!;
      expect(response.ok()).toBe(true);
      const { saved_tasks } = await response.json();
      expect(saved_tasks.head).toMatch(/^[1-9]\d*$/);
      expect(saved_tasks.rows).toEqual([expect.objectContaining({ title: note.title, node_id: note.id, id: expect.any(String) })]);
      return saved_tasks.rows[0].id as string;
    }));
    expect(receipts[0]).not.toBe(receipts[1]);
    await expectApplied(receipts, tasks(b));
    release();
    await expectOnline(page);
    await expectNoPending(page);

    const check = async (phase: string) => {
      for (const [note, other] of [[a, b], [b, a]] as const) {
        await focus(note);
        await expect(editor(note)).toContainText(note.title);
        await expect(editor(note)).not.toContainText(other.title);
        await expect(panel(note).locator(".info-fn-sync")).toHaveCount(0);
        await expect(tasks(note).locator(".info-fn-count")).toHaveText("1");
        if (await tasks(note).getAttribute("aria-expanded") !== "true") await tasks(note).click();
        await expect(panel(note).locator(".info-fn-detail", { hasText: note.title })).toBeVisible();
        await expect(panel(note)).not.toContainText(other.title);
        await page.screenshot({ path: info.outputPath(`${phase}-${note === a ? "a" : "b"}.png`) });
      }
    };
    await check("replayed");
    const swapped = async () => (await editor(b).boundingBox())!.x < (await editor(a).boundingBox())!.x;
    expect(await swapped()).toBe(false);
    await page.locator("[data-pane-swap]").click();
    await expect(page).toHaveURL(url => url.searchParams.get("node") === b.id && url.searchParams.get("right") === `note:${a.id}:content`);
    await expect.poll(swapped).toBe(true);
    await check("swapped");
    await page.reload();
    await check("reloaded");
    expect(await swapped()).toBe(true);

    const snapshot = await (await request.get("/api/bootstrap")).json();
    for (const [i, note] of [a, b].entries()) {
      const stored = await (await request.get(`/api/nodes/${note.id}`)).json();
      expect(stored.markdown).toBe(`${note.body}\n${note.line}\n`);
      expect(snapshot.tasks.filter((row: { node_id: string }) => row.node_id === note.id))
        .toEqual([expect.objectContaining({ id: receipts[i], title: note.title })]);
    }
  } finally {
    release();
    await context.setOffline(false);
    await closeSideBySide(request, page);
    for (const id of ids) await request.delete(`/api/nodes/${id}`, H);
  }
});
