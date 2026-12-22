import { test, expect, type Page } from "@playwright/test";
import { ready, H, closeSideBySide } from "./helpers";
import { makeReviewCard } from "./reviewFixtures";

// D5 — settable landing (today / home / resume-last) + the home node's
// auto-content strip. Contracts pinned:
//   • landing follows the per-user setting;
//   • a ?node= deep link ALWAYS wins (non-clobbering);
//   • the home node renders the auto strip (today button etc.) above its body.

test("landing setting 'home' opens the home node with its auto-content strip", async ({ page }) => {
  const stamp = Date.now();
  const home = await (await page.request.post("/api/nodes", {
    ...H, data: { title: `Start here ${stamp}`, markdown: "## My MOC\n\nhand-authored part" },
  })).json();
  const patched = await page.request.patch("/api/workspace", { ...H, data: { home_node_id: home.id } });
  expect(patched.ok(), `PATCH /api/workspace → ${patched.status()}: ${await patched.text()}`).toBeTruthy();

  await page.addInitScript(() => localStorage.setItem("home.landing", "home"));
  await ready(page, "/");
  await expect(page).toHaveURL(new RegExp(`node=${home.id}`));
  const strip = page.locator(".home-start");
  await expect(strip).toBeVisible();
  await expect(strip.getByText("Open today's note")).toBeVisible();
  await page.screenshot({ path: "/tmp/pw-output/shots/home-start.png" });

  // The strip's today button is a real door.
  await strip.getByText("Open today's note").click();
  await expect(page).not.toHaveURL(new RegExp(`node=${home.id}`));
});

test("landing setting 'resume' restores the last location", async ({ page }) => {
  const stamp = Date.now();
  const note = await (await page.request.post("/api/nodes", {
    ...H, data: { title: `Resume me ${stamp}`, markdown: "left off here" },
  })).json();

  await page.addInitScript((nodeId) => {
    localStorage.setItem("home.landing", "resume");
    // The last location is kept per account (lib/prefs: scope "account", key
    // `onden.lastLocation:account-v1:<account>`); the saved session already
    // holds one, which wins over the unscoped key — set that one.
    const at = `?view=notes&node=${nodeId}&lens=editor`;
    localStorage.setItem("onden.lastLocation", at);
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("onden.lastLocation:account-v1:")) localStorage.setItem(key, at);
    }
  }, note.id);
  await ready(page, "/");
  await expect(page).toHaveURL(new RegExp(`node=${note.id}`));
});

test("a deep link always beats the landing setting (non-clobbering)", async ({ page }) => {
  const stamp = Date.now();
  const target = await (await page.request.post("/api/nodes", {
    ...H, data: { title: `Deep link ${stamp}`, markdown: "x" },
  })).json();

  await page.addInitScript(() => localStorage.setItem("home.landing", "home"));
  await ready(page, `/?view=notes&node=${target.id}`);
  await expect(page).toHaveURL(new RegExp(`node=${target.id}`));
});

async function setHome(page: Page, id: string | null) {
  expect((await page.request.patch("/api/workspace", { ...H, data: { home_node_id: id } })).ok()).toBe(true);
}

test("both panes show the home strip only on the home note and navigate independently", async ({ page }, info) => {
  await closeSideBySide(page.request, page);
  const { workspace } = await (await page.request.get("/api/bootstrap?bodies=none", H)).json();
  const stamp = Date.now();
  const create = async (title: string) => (await (await page.request.post("/api/nodes", {
    ...H, data: { title, markdown: "Home strip probe" },
  })).json()).id as string;
  const home = await create(`Home ${stamp}`);
  const recent = await create(`Recent ${stamp}`);
  try {
    await setHome(page, home);
    await ready(page, `/?view=notes&node=${home}&right=note:${home}:content`);
    const a = page.locator("[data-pane-id=A] .home-start");
    const b = page.locator("[data-pane-id=B] .home-start");
    await expect(a).toBeVisible();
    await expect(b).toBeVisible();
    for (const strip of [a, b]) {
      await expect(strip.getByText(`Recent ${stamp}`)).toBeVisible();
      await expect(strip.getByText("Open today's note")).toBeVisible();
    }
    await page.evaluate(() => document.fonts.ready);
    expect((await b.boundingBox())!.y).toBe((await a.boundingBox())!.y);
    await page.screenshot({ path: info.outputPath("both-home.png") });
    await page.locator("[data-pane-swap]").click();
    await b.getByText(`Recent ${stamp}`).click();
    await expect(b).toHaveCount(0);
    await expect(a).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("node")).toBe(recent);
    await page.screenshot({ path: info.outputPath("recent.png") });
    await a.getByText("Open today's note").click();
    await expect(a).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.get("node")).toBe(recent);

    await ready(page, `/?view=notes&node=${home}&right=note:${home}:content`);
    await b.getByText("Open today's note").click();
    await expect(b).toHaveCount(0);
    await expect(a).toBeVisible();
  } finally {
    await setHome(page, workspace.home_node_id);
    await closeSideBySide(page.request, page);
    for (const id of [home, recent]) await page.request.delete(`/api/nodes/${id}`, H);
  }
});

test("long home lists keep both note bodies usable in a short window", async ({ page }, info) => {
  await closeSideBySide(page.request, page);
  const { workspace } = await (await page.request.get("/api/bootstrap?bodies=none", H)).json();
  const created: string[] = [];
  try {
    const titles = ["Study", ...Array.from({ length: 5 }, (_, i) => `Lab${i}-${"LongReference".repeat(10)}`)];
    for (const title of titles) {
      const response = await page.request.post("/api/nodes", { ...H, data: { title, markdown: "Reading notes" } });
      expect(response.ok()).toBe(true);
      created.push((await response.json()).id);
    }
    const home = created[0]!;
    await setHome(page, home);
    await page.setViewportSize({ width: 906, height: 520 });
    await ready(page, `/?view=notes&node=${home}&right=note:${home}:content`);
    const strips = page.locator(".home-start");
    await expect(strips).toHaveCount(2);
    await expect(page.locator(".note-document")).toHaveCount(2);
    await expect(strips.getByText(/^Lab0-/)).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
    const sizes = await strips.evaluateAll(rows => rows.map(strip => {
      const note = strip.parentElement!.querySelector(".note-document")!;
      return { width: strip.clientWidth, overflow: strip.scrollWidth - strip.clientWidth,
        list: strip.clientHeight, content: strip.scrollHeight, note: note.clientHeight,
        bottom: note.getBoundingClientRect().bottom };
    }));
    console.log("Home sizes", JSON.stringify(sizes));
    await page.screenshot({ path: info.outputPath("short-home.png") });
    expect(sizes[0]!.list).toBe(sizes[1]!.list);
    expect(sizes[0]!.note).toBe(sizes[1]!.note);
    for (const size of sizes) {
      expect(size.overflow).toBe(0);
      expect(size.note).toBeGreaterThan(200);
      expect(size.bottom).toBeLessThanOrEqual(521);
    }
    for (const strip of await strips.all()) {
      const last = strip.getByText(/^Lab0-/);
      await strip.getByText(/^Lab1-/).focus();
      await page.keyboard.press("Tab");
      await expect(last).toBeFocused();
      await expect(last).toBeInViewport();
    }
    await page.screenshot({ path: info.outputPath("last-row.png") });
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(strips).toHaveCount(1);
    await expect.poll(() => strips.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    const phoneNote = page.locator(".note-document");
    await expect(phoneNote).toBeInViewport();
    await strips.getByText(/^Lab0-/).focus();
    await expect(strips.getByText(/^Lab0-/)).toBeInViewport();
    await page.screenshot({ path: info.outputPath("phone.png") });
  } finally {
    await setHome(page, workspace.home_node_id);
    await closeSideBySide(page.request, page);
    for (const id of created) await page.request.delete(`/api/nodes/${id}`, H);
  }
});

for (const statusSide of ["A", "B"]) {
  test(`home review links open status in ${statusSide} and all cards in the other pane`, async ({ page, context }, info) => {
    const { workspace } = await (await page.request.get("/api/bootstrap?bodies=none", H)).json();
    const { value } = await (await page.request.get("/api/me/prefs/reviewScope")).json();
    const { id } = await (await page.request.post("/api/nodes", {
      ...H, data: { title: `Study plan ${Date.now()}`, markdown: "Revision" },
    })).json();
    try {
      await setHome(page, id);
      await makeReviewCard(page.request, id);
      // Opening the count must override a previous scope, even with only one card due.
      expect((await page.request.put("/api/me/prefs/reviewScope", { ...H, data: { value: `root.${id}` } })).ok()).toBe(true);
      await ready(page, `/?view=notes&node=${id}&right=note:${id}:content`);
      const status = page.locator(`[data-pane-id=${statusSide}]`);
      const study = page.locator(`[data-pane-id=${statusSide === "A" ? "B" : "A"}]`);
      await status.getByRole("button", { name: "Review status" }).click();
      await expect(status.getByRole("button", { name: "Back to review" })).toBeVisible();
      await expect(study.locator(".home-start-review")).toBeVisible();
      await page.locator("[data-pane-swap]").click();
      await study.getByRole("button", { name: /notes? ready to review/ }).click();
      await expect(study.locator(".review-scope-name")).toHaveText("All");
      await expect(status.getByRole("button", { name: "Back to review" })).toBeVisible();
      await expect.poll(() => {
        const params = new URL(page.url()).searchParams;
        return [params.get("m"), new URLSearchParams(params.get("right") ?? "").get("m")];
      }).toEqual(statusSide === "A" ? ["all", "status"] : ["status", "all"]);
      await page.goBack();
      await expect(study.locator(".home-start-review")).toBeVisible();
      await expect(status.getByRole("button", { name: "Back to review" })).toBeVisible();
      await page.goForward();
      await expect(study.locator(".review-scope-name")).toHaveText("All");
      await expect(study.locator(".review-card-title, .review-done").first()).toBeVisible();
      await expect(status.getByRole("region", { name: "Today" })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`home-status-${statusSide}.png`) });
      await page.reload();
      await expect(page.locator(".review-scope-name")).toHaveText("All");
      await expect(page.getByRole("button", { name: "Back to review" })).toBeVisible();
    } finally {
      await page.goto("about:blank");
      await closeSideBySide(page.request, context);
      await page.request.put("/api/me/prefs/reviewScope", { ...H, data: { value } });
      await setHome(page, workspace.home_node_id);
      await page.request.delete(`/api/nodes/${id}`, H);
    }
  });
}
