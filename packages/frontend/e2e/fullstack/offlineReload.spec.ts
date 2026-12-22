// #2361: a device that holds this workspace reloads the page with no network. It must open its own copy, offline,
// within seconds: on 2026-12-04 a tablet stayed on the boot spinner for minutes instead, and when the network came back
// the workspace check could not be passed. The reload is served by the app's service worker (public/sw.js: the shell,
// the code and the local database's wasm), the notes by the local copy (lib/localDb); nothing reaches the server.
//
// What this does NOT reproduce: a Wi-Fi with no way out, where requests hang until the connection times out instead of
// failing at once (Playwright's offline mode fails them at once). That case is pinned in unit tests: the service
// worker's network wait (serviceWorkerCache.test.ts), the sign-in check's deadline (sessionCheckDeadline.test.ts), the
// local copy's worker that does not answer (offlineBootWorkerHang.test.ts, localCopyWorkerRestart.test.ts).
import { test, expect } from "@playwright/test";
import { H, ready, expectOfflineReady, copySaved, openTodo, taskRow } from "./helpers";

test("an offline reload opens this device's copy within 20 seconds", async ({ page, context }) => {
  const words = `kept on this device ${Date.now()}`;
  const created = await page.request.post("/api/nodes", { ...H, data: { title: `Offline reload ${Date.now()}`, markdown: words } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  // The note itself, not its row: the sidebar draws only the rows in view, and earlier tests may have filled the list.
  await ready(page, `/?view=notes&node=${id}`);
  const body = page.locator(".cm-content").filter({ hasText: words });
  await expect(body).toBeVisible({ timeout: 15_000 });
  // As a device that has used Onden online: the screens' code is on hand, the service worker serves this page, and the
  // copy has been saved.
  await expectOfflineReady(page);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => copySaved(page), { timeout: 20_000 }).toBe(true);

  await context.setOffline(true);
  const started = Date.now();
  await page.reload({ waitUntil: "load" });
  const shell = page.locator(".app-topbar nav, .mobile-bottom-nav").filter({ visible: true }).first();
  await expect(shell).toBeVisible({ timeout: 20_000 });
  await expect(body).toBeVisible({ timeout: 20_000 });
  const seconds = (Date.now() - started) / 1000;
  expect(seconds).toBeLessThan(20);
  // Usable: no boot spinner, no workspace check over it.
  await expect(page.locator(".app-boot-screen")).toHaveCount(0);
  await expect(page.locator(".membership-gate")).toHaveCount(0);

  // Back online: the workspace check runs and lets go (it used to stay up with "This device has no local copy").
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".membership-gate")).toHaveCount(0, { timeout: 30_000 });
  await expect(body).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`offline task count stays unknown until the local rows arrive at ${width}px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const title = `Bring book ${Date.now()}`;
    const created = await page.request.post("/api/nodes", { ...H, data: { title, markdown: "" } });
    expect(created.ok()).toBe(true);
    const { id } = await created.json();
    try {
      expect((await page.request.post(`/api/nodes/${id}/tasks`, { ...H, data: { title } })).ok()).toBe(true);
      await ready(page, "/?view=tasks");
      await openTodo(page);
      const row = taskRow(page, title);
      await expect(row).toBeVisible();
      await expectOfflineReady(page);
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await expect.poll(() => copySaved(page)).toBe(true);

      // Delay just the second local read. The service worker serves the app and
      // the real database supplies the rows, without a server refresh.
      await page.addInitScript(() => {
        Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
          apply(post, worker, args) {
            const send = () => Reflect.apply(post, worker, args);
            if (args[0]?.op !== "loadBootstrapRelations") return send();
            document.documentElement.dataset.waitingForTasks = "true";
            window.addEventListener("resume-task-read", send, { once: true });
          },
        });
      });
      await context.setOffline(true);
      await page.reload({ waitUntil: "load" });
      await expect(page.locator("html")).toHaveAttribute("data-waiting-for-tasks", "true");
      const todo = await openTodo(page);
      const count = page.locator(".tasks-page .tasks-mode-count").first();
      await expect(count).toHaveCount(0);
      await expect(todo.getByRole("status")).toHaveText("Loading…");
      await page.screenshot({ path: info.outputPath(`before-read-${width}.png`) });
      await page.evaluate(() => window.dispatchEvent(new Event("resume-task-read")));
      await expect(row).toBeVisible();
      await expect(count).toHaveText(/^[1-9][0-9]*$/);
      await expect(todo.getByText("Loading…")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`after-read-${width}.png`) });
    } finally {
      await context.setOffline(false);
      await page.request.delete(`/api/nodes/${id}`, H);
    }
  });
}
