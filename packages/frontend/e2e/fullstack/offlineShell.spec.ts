// The page a device opens after a deploy (2026-11-23: the owner's phone kept opening builds from before the
// 2026-11-22 deploy for a day; nginx saw no page request at all for those openings).
//
// Part A drives the service worker the stack serves (public/sw.js, fetched from the stack and served unchanged from a
// small local server here, so the test can "deploy" a new page and cut the network at will). What it found before the
// fix: a history navigation (back/forward; Chrome restores a PWA it had closed the same way) was answered from the
// browser's HTTP cache — the page from before the deploy — without asking the server, and that old page then replaced
// the offline shell, so the next opening without a network was old too.
//
// Part B drives the app on the stack: a page that learns it is older than the server (the server speaks a newer sync
// protocol). The open workspace only offers the reload and waits for the person (lib/buildVersion.ts): text typed into a
// box lives only in its component, so a reload nobody asked for could lose it. Only a loading screen reloads by itself,
// and only once (components/BootWatchdog.tsx, lib/lazyWithReload.ts reloadOnceForNewVersion).
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BASE, fillWhenReady, openSidebarSearch, phoneNotesHome, ready, sidebarSearch } from "./helpers";
import { E2E_CLIENT_PROTOCOL } from "./hostContract";

const SERVER_PROTOCOL_HEADER = "x-onden-server-protocol";

/** A stand-in for the frontend: serves the stack's own sw.js and a page whose build the test switches (a deploy). Like
 *  the real app, the page runs only once its hashed code file has loaded (`data-ran`), and a deploy serves only its own
 *  code files: the old build's are gone from the server. A deploy also changes sw.js's bytes (as a real deploy that
 *  touches public/sw.js does), so the browser installs the new worker on its next check. */
type Frontend = {
  origin: string; deploy(build: string): void; pageRequests(): number;
  /** Unreachable (true) or reachable again: every connection is dropped, as when the device's network is not up yet. */
  unreachable(down: boolean): void;
  close(): Promise<void>;
};

async function startFrontend(sw: string): Promise<Frontend> {
  let build = "v1";
  let pageRequests = 0;
  let down = false;
  const server: Server = createServer((req, res) => {
    if (down) { req.socket.destroy(); return; }
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/sw.js") {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=0" });
      return res.end(`${sw}\n// deploy ${build}\n`);
    }
    if (path === `/_astro/entry-${build}.js`) {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=31536000, immutable" });
      // And, like the app once its workspace is up, it tells the worker what it loaded (lib/rememberLoadedFiles.ts).
      return res.end(`document.body.dataset.ran = ${JSON.stringify(build)};
navigator.serviceWorker.ready.then((reg) => reg.active.postMessage({ type: "remember", ran: true,
  urls: performance.getEntriesByType("resource").map((entry) => entry.name) }));`);
    }
    if (path === "/") {
      pageRequests++;
      // What the app's frontend sends for its page (Astro's static server): revalidate every time, ETag per build.
      const etag = `"${build}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { etag, "cache-control": "public, max-age=0" });
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", etag, "cache-control": "public, max-age=0" });
      return res.end(`<!doctype html><title>${build}</title><body data-build="${build}">${build}`
        + `<script type="module" src="/_astro/entry-${build}.js"></script>`
        + `<script>navigator.serviceWorker.register("/sw.js");</script>`);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    deploy: (next) => { build = next; },
    pageRequests: () => pageRequests,
    unreachable: (next) => { down = next; },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const shownBuild = (page: Page) => page.evaluate(() => document.body.dataset.build ?? null);
/** The build whose code actually ran in the page (null: the page opened but its code file never loaded). */
const ranBuild = async (page: Page) => {
  await page.waitForLoadState("load");
  return page.evaluate(() => document.body.dataset.ran ?? null);
};
/** The build of the offline shell the worker keeps (what an opening without a network gets). */
const shellBuild = (page: Page) => page.evaluate(async () => {
  const shell = await caches.match("/");
  return shell ? /data-build="(\w+)"/.exec(await shell.text())?.[1] ?? null : null;
});

/** Open the page once so the worker is installed and in control, the way a device has been using the app. */
async function installed(browser: Browser, frontend: Frontend): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: "allow", baseURL: frontend.origin });
  const page = await context.newPage();
  await page.goto("/?view=notes");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  expect(await ranBuild(page)).toBe("v1");
  return { context, page };
}

test.describe("the offline shell follows the deploy", () => {
  let frontend: Frontend;
  test.beforeEach(async ({ request }) => {
    const sw = await request.get(`${BASE}/sw.js`);
    expect(sw.ok(), "the stack serves the service worker").toBe(true);
    frontend = await startFrontend(await sw.text());
  });
  test.afterEach(async () => { await frontend.close(); });

  test("with the network up, every kind of opening after a deploy shows the new page @critical", async ({ browser }) => {
    const { context, page } = await installed(browser, frontend);
    await page.goto("/?view=notes&node=a");
    await page.goto("/?view=notes&node=b");
    expect(await shownBuild(page)).toBe("v1");

    frontend.deploy("v2");
    const before = frontend.pageRequests();
    await page.goBack();
    expect(await shownBuild(page), "back to a page opened before the deploy").toBe("v2");
    await page.goForward();
    expect(await shownBuild(page), "forward again").toBe("v2");
    await page.reload();
    expect(await shownBuild(page), "reload").toBe("v2");
    await page.goto("/?view=notes&node=a");
    expect(await shownBuild(page), "an address opened before the deploy").toBe("v2");
    expect(await ranBuild(page)).toBe("v2");
    expect(frontend.pageRequests() - before, "each opening asked the server").toBe(4);
    await expect.poll(() => shellBuild(page), "none of them put the old page back as the offline shell").toBe("v2");
    await context.close();
  });

  test("old shell, deploy, open offline (old shell works), network back: the next opening is the new page, and so is the shell @critical", async ({ browser }) => {
    const { context, page } = await installed(browser, frontend);
    await expect.poll(() => shellBuild(page)).toBe("v1");

    frontend.deploy("v2");
    // The phone wakes up before its network does: the page request cannot reach the server.
    frontend.unreachable(true);
    await page.goto("/?view=notes&lens=editor");
    expect(await shownBuild(page), "offline, the device still opens the app it has").toBe("v1");
    expect(await ranBuild(page), "and its code runs").toBe("v1");

    // The network comes back. The next opening (an old page that knows it is old reloads by itself, lib/buildVersion.ts)
    // gets the new page from the server, and that page, which this device now ran, becomes the shell.
    frontend.unreachable(false);
    await page.reload();
    expect(await shownBuild(page)).toBe("v2");
    expect(await ranBuild(page)).toBe("v2");
    await expect.poll(() => shellBuild(page)).toBe("v2");

    // Next opening without a network (the next wake-up): the new page, and it runs.
    frontend.unreachable(true);
    await page.goto("/?view=notes");
    expect(await shownBuild(page)).toBe("v2");
    expect(await ranBuild(page)).toBe("v2");
    await context.close();
  });

  // A shell swapped to a build this device never opened has code files the device never
  // fetched: the next opening without a network would get that shell, find its code file nowhere, and never start.
  test("the offline shell is never a build this device has not run: an update of the worker keeps it openable offline @critical", async ({ browser }) => {
    const { context, page } = await installed(browser, frontend);

    // Deploy v2, sw.js included. The open v1 page never navigates: the browser installs the new worker on its own check,
    // and the page, having heard the server is another build, would ask the worker for the new page as the old code did.
    frontend.deploy("v2");
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      await reg.update();
      await new Promise<void>((resolve) => {
        if (!reg.installing && !reg.waiting) { resolve(); return; }
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
      });
      const channel = new MessageChannel();
      reg.active?.postMessage({ type: "refresh-shell" }, [channel.port2]);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });

    frontend.unreachable(true);
    await page.goto("/?view=notes");
    expect(await ranBuild(page), "opened without a network, the app's code runs").not.toBeNull();
    await context.close();
  });
});

// The app's own registration (pages/index.astro): updateViaCache "all" would let a long-cached old sw.js hide a deploy's
// fixed one; the default ("imports") makes the browser compare sw.js with the server on every opening.
test("the app registers its worker so the browser checks sw.js with the server on every opening @critical", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    (window as unknown as { __swRegistrations: unknown[] }).__swRegistrations = calls;
    const original = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    navigator.serviceWorker.register = (url: string | URL, options?: RegistrationOptions) => {
      calls.push({ url: String(url), updateViaCache: options?.updateViaCache ?? null });
      return original(url, options);
    };
  });
  await ready(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __swRegistrations: unknown[] }).__swRegistrations.length)).toBeGreaterThan(0);
  const calls = await page.evaluate(() => (window as unknown as { __swRegistrations: { url: string; updateViaCache: string | null }[] }).__swRegistrations);
  for (const call of calls) {
    expect(new URL(call.url, "http://x").pathname).toBe("/sw.js");
    expect(call.updateViaCache).not.toBe("all");
  }
});

/** Make every API answer say the server speaks a newer sync protocol than this page, until `until()` says stop. */
async function serverSpeaksNewerProtocol(context: BrowserContext, until: () => boolean): Promise<void> {
  await context.route("**/api/**", async (route) => {
    // The event stream never ends; fetching it here would hang. It carries no protocol decision.
    if (until() || route.request().url().includes("/api/events/stream")) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), [SERVER_PROTOCOL_HEADER]: String(E2E_CLIENT_PROTOCOL + 1) } });
  });
}

/** Count the app's page loads from now on. */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on("load", () => { loads++; });
  return () => loads;
}

test.describe("a page older than the server", () => {
  test("the open workspace keeps what was typed and only offers the reload; pressing it opens the new version @critical", async ({ page, context, isMobile }) => {
    test.setTimeout(90_000);
    if (isMobile) await phoneNotesHome(page);
    else await ready(page);
    const loads = countLoads(page);
    // The deploy: from now on the server is newer, until the page reloads (then it is the page the server serves).
    let reloaded = false;
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) reloaded = true; });
    // Text that lives only in a search box (no draft, no queue). It is typed before the deploy: once the page is old the workspace check may cover
    // the box at any moment (its card then offers the reload, components/MembershipGate), and typing into a covered box does nothing.
    const search = await openSidebarSearch(page);
    const typed = `shell-${Date.now()}`;
    await fillWhenReady(search, typed);
    await serverSpeaksNewerProtocol(context, () => reloaded);
    // A note search asks the server, so one more letter tells the page it is old (unless another request has, and the card is already up).
    await page.keyboard.press("x");

    // The notice's button, or the workspace check card's when that card is up: either is the person's own reload.
    const gateReload = page.locator(".membership-gate").getByRole("button", { name: /Reload page|重新載入頁面/ });
    const noticeReload = page.getByRole("button", { name: /New version available|有新版，重新載入/ });
    const offer = gateReload.or(noticeReload).first();
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(5_000);
    expect(loads(), "the workspace does not reload by itself").toBe(0);
    // The card covers the workspace and hides it from assistive technology (BuilderWorkspace, aria-hidden), so the box is looked up as hidden too.
    const covered = page.getByRole("searchbox", { name: /^(Search notes…|搜尋筆記…)$/, includeHidden: true });
    await expect(covered, "what was typed is still there").toHaveValue(new RegExp(`^${typed}x?$`));

    await ((await gateReload.isVisible()) ? gateReload : noticeReload).click();
    await expect.poll(loads, { timeout: 30_000, message: "pressing the button reloads once" }).toBe(1);
    await page.locator(".app-topbar nav, .mobile-bottom-nav").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(3_000);
    expect(loads(), "no second reload").toBe(1);
    await expect(page.getByText(/New version available — reload|有新版，重新載入/)).toHaveCount(0);
  });

  test("a loading screen reloads once by itself; still older after that, it stops and offers the button, no loop @critical", async ({ page, context }) => {
    test.setTimeout(90_000);
    // Newer from the first request, so the page learns it is old on the loading screen, before the workspace.
    await serverSpeaksNewerProtocol(context, () => false); // the reload brings back the same old page
    const loads = countLoads(page);
    await page.goto("/?view=notes", { waitUntil: "load" });

    await expect.poll(loads, { timeout: 30_000, message: "the loading screen reloaded by itself once" }).toBe(2);
    // The same build cannot reload by itself again: what is left is a button the person presses — the loading screen's,
    // or the workspace notice's when the page went on to the cached workspace (a held sync counts as not reached).
    await expect(page.getByRole("button", { name: /Reload page|重新載入頁面|New version available|有新版/ }).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(8_000);
    expect(loads(), "no second automatic reload").toBe(2);
  });
});
