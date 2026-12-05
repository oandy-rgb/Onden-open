// #2361: a device that holds this workspace reloads the page with no network. It must open its own copy, offline,
// within seconds: on 2026-12-04 a tablet stayed on the boot spinner for minutes instead, and when the network came back
// the workspace check could not be passed. The reload is served by the app's service worker (public/sw.js: the shell,
// the code and the local database's wasm), the notes by the local copy (lib/localDb); nothing reaches the server.
//
// What this does NOT reproduce: a Wi-Fi with no way out, where requests hang until the connection times out instead of
// failing at once (Playwright's offline mode fails them at once). That case is pinned in unit tests: the service
// worker's network wait (serviceWorkerCache.test.ts), the sign-in check's deadline (sessionCheckDeadline.test.ts), the
// local copy's worker that does not answer (offlineBootWorkerHang.test.ts, localCopyWorkerRestart.test.ts).
import { test, expect, type Page } from "@playwright/test";
import { H, ready, expectOfflineReady } from "./helpers";

/** Whether the page saved its local copy (the snapshot in IndexedDB `onden-storage`, store `sqlite`). */
function copySaved(page: Page): Promise<boolean> {
  return page.evaluate(() => new Promise<boolean>((resolve) => {
    const open = indexedDB.open("onden-storage");
    open.onerror = () => resolve(false);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("sqlite")) { db.close(); resolve(false); return; }
      const count = db.transaction("sqlite", "readonly").objectStore("sqlite").getAllKeys();
      count.onsuccess = () => { db.close(); resolve((count.result as IDBValidKey[]).some((key) => String(key).startsWith("db:account-v1:"))); };
      count.onerror = () => { db.close(); resolve(false); };
    };
  }));
}

test("an offline reload opens this device's copy within 20 seconds", async ({ page, context }) => {
  const title = `Offline reload ${Date.now()}`;
  const created = await page.request.post("/api/nodes", { ...H, data: { title, markdown: "kept on this device" } });
  expect(created.ok()).toBe(true);
  await ready(page, "/?view=notes");
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 });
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
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 20_000 });
  const seconds = (Date.now() - started) / 1000;
  expect(seconds).toBeLessThan(20);
  // Usable: no boot spinner, no workspace check over it.
  await expect(page.locator(".app-boot-screen")).toHaveCount(0);
  await expect(page.locator(".membership-gate")).toHaveCount(0);

  // Back online: the workspace check runs and lets go (it used to stay up with "This device has no local copy").
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".membership-gate")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(title).first()).toBeVisible();
});
