// ⑥ composite learning flow — "Review cards under this note" scopes a study
// session to one lecture's subtree (its deck), so cards are reviewed where
// they live ("卡片長在空間結構上"), not from one global pile. The scoped queue
// is only a filter: the person's one daily cap still covers it.
import { test, expect, type Page } from "@playwright/test";
import { ready, H, closeSideBySide, openFeature, openModuleCard } from "./helpers";
import { makeReviewCard } from "./reviewFixtures";


const mk = (page: Page, title: string, parent_id?: string) =>
  page.request.post("/api/nodes", { ...H, data: { title, markdown: `${title} body`, parent_id } }).then((r) => r.json());

test("'Review cards under this note' studies only the note's subtree", async ({ page }) => {
  const stamp = Date.now();

  // A lecture deck (L → a1 → a2) and an unrelated card in another deck.
  const lecture = await mk(page, `Lecture ${stamp}`);
  const a1 = await mk(page, `Card A1 ${stamp}`, lecture.id);
  const a2 = await mk(page, `Card A2 ${stamp}`, a1.id);
  const outsider = await mk(page, `Outsider ${stamp}`);
  for (const id of [a1.id, a2.id, outsider.id]) {
    await makeReviewCard(page.request, id);
  }

  await ready(page, `/?view=notes&node=${lecture.id}`);
  await page.waitForTimeout(1000);

  // Run the note-scoped palette action.
  await page.locator(".palette-trigger").click();
  await page.locator(".palette-input-wrap input").fill(">Review cards under this note");
  await page.locator(".palette-item", { hasText: "Review cards under this note" }).click();

  // The drawer shows the scope and exactly the subtree's two cards — the
  // outsider (a different deck) is excluded.
  await expect(page.locator(".review-scope-button")).toContainText(`Lecture ${stamp}`);
  await expect(page.locator(".review-count")).toHaveText("2 left");
  await expect(page.locator(".review-card-title")).toContainText(stamp.toString());

  // Grade both subtree cards; the "done" state confirms the session held
  // exactly those two — nothing from the global pile leaked into the scope.
  // Each card greets you front-side-up: reveal the answer before the grade
  // buttons render (the review module's recall-then-reveal UX) — the gate
  // resets per card, so reveal before EVERY grade.
  await page.locator(".review-reveal").click();
  await page.locator(".review-grade--3").click();
  await expect(page.locator(".review-count")).toHaveText("1 left");
  await page.locator(".review-reveal").click();
  await page.locator(".review-grade--3").click();
  await expect(page.locator(".review-done")).toContainText("2 reviewed");

  // The outsider was never touched — still a new card (no review state). Asked of the
  // card itself: the GLOBAL queue only lists as many cards as the person's daily cap allows,
  // which earlier specs of the day can use up.
  const outsiderState = await (await page.request.get(`/api/review/${outsider.id}/state`)).json();
  expect(outsiderState.state).toBeNull();
  // And it was never part of the lecture's scope.
  const scoped = await (await page.request.get(`/api/review/queue?root=${lecture.id}`)).json();
  expect(scoped.cards.some((c: { node_id: string }) => c.node_id === outsider.id)).toBe(false);
});

test("two review scopes keep their own answers and grade only the active card after swapping", async ({ page }) => {
  const saved = await page.request.get("/api/me/prefs/reviewScope");
  expect(saved.ok()).toBe(true);
  const { value } = await saved.json();
  const stamp = Date.now();
  const a = await mk(page, `Left deck ${stamp}`);
  const b = await mk(page, `Right deck ${stamp}`);
  try {
    await makeReviewCard(page.request, a.id);
    await makeReviewCard(page.request, b.id);
    const right = encodeURIComponent(`view=review&m=root.${b.id}`);
    await ready(page, `/?view=review&m=root.${a.id}&right=${right}`);
    const first = page.locator("[data-pane-id=A]");
    const second = page.locator("[data-pane-id=B]");
    await expect(first.locator(".review-card-title")).toHaveText(`Left deck ${stamp}`);
    await expect(second.locator(".review-card-title")).toHaveText(`Right deck ${stamp}`);

    await second.locator(".review-card-title").click();
    await page.keyboard.press("Space");
    await expect(second.locator(".review-grade--3")).toBeVisible();
    await expect(first.locator(".review-reveal")).toBeVisible();
    await first.locator(".review-card-title").click();
    await page.keyboard.press("Enter");
    await expect(first.locator(".review-grade--3")).toBeVisible();
    await page.locator("[data-pane-swap]").click();
    await expect(page.locator(".split-root")).toHaveAttribute("data-swapped", "true");
    await page.keyboard.press("3");
    await expect(first.locator(".review-done")).toContainText("1 reviewed");
    await expect(second.locator(".review-grade--3")).toBeVisible();
    const other = await page.request.get(`/api/review/${b.id}/state`);
    expect(other.ok()).toBe(true);
    expect((await other.json()).state).toBeNull();
  } finally {
    await page.goto("about:blank");
    await page.request.put("/api/me/prefs/reviewScope", { ...H, data: { value } });
    for (const { id } of [a, b]) await page.request.delete(`/api/nodes/${id}`, H);
  }
});

for (const [active, from] of [["B", "top bar"], ["A", "top bar"], ["B", "settings"], ["A", "settings"]] as const) {
  test(`${from} opens Review in the active pane ${active} after swapping`, async ({ page, context }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const a = await mk(page, "First lecture");
    const b = await mk(page, "Second lecture");
    try {
      await ready(page, `/?view=notes&node=${a.id}&right=note:${b.id}:content`);
      await page.locator("[data-pane-swap]").click();
      await expect(page.locator(".split-root")).toHaveAttribute("data-swapped", "true");
      const here = page.locator(`[data-pane-id=${active}]`);
      const other = page.locator(`[data-pane-id=${active === "A" ? "B" : "A"}]`);
      await here.locator(".cm-content").click();
      if (from === "settings") {
        const card = await openModuleCard(page, "review", { settings: true });
        await card.getByRole("button", { name: "Open Review", exact: true }).click();
        await expect(card).toHaveCount(0);
      } else {
        await openFeature(page, "Review");
      }
      await expect(here.getByRole("button", { name: "Review status" })).toBeVisible();
      await expect(other.locator(".cm-content")).toContainText(active === "A" ? "Second lecture body" : "First lecture body");
      await page.screenshot({ path: info.outputPath(`review-in-${active}.png`) });
    } finally {
      await page.goto("about:blank");
      await closeSideBySide(page.request, context);
      for (const note of [a, b]) await page.request.delete(`/api/nodes/${note.id}`, H);
    }
  });
}

for (const screen of ["study", "status"]) {
  test(`Review layout keeps the same inset on both sides for ${screen}`, async ({ page, context }, info) => {
    const { value } = await (await page.request.get("/api/me/prefs/reviewScope")).json();
    const card = await mk(page, "Reading plan");
    try {
      await closeSideBySide(page.request, context);
      await makeReviewCard(page.request, card.id);
      const address = `view=review&m=${screen === "status" ? "status" : `root.${card.id}`}`;
      const loaded = page.locator(screen === "status" ? ".review-status-today" : ".review-card-title");
      await page.setViewportSize({ width: 1806, height: 800 });
      await ready(page, `/?${address}`);
      await expect(loaded).toBeVisible();
      const panel = page.locator(".review-panel");
      const measure = () => panel.evaluateAll(panels => panels.map(el => {
        // A swapped first side keeps its grid behind the second page, so with two pages the pane, not the grid, is the host.
        const pane = el.closest("[data-pane-id]")?.getBoundingClientRect();
        const host = pane?.width ? pane : el.parentElement!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        // A computer's page names itself inside the panel; a phone's in the row above it (PhonePageHead).
        const title = el.querySelector(".panel-header-title")?.getBoundingClientRect();
        return {
          width: box.width, maxWidth: Math.min(host.width, 760),
          center: Math.round(box.left + box.right - host.left - host.right),
          inset: title ? title.left - box.left : null, top: title ? title.top - box.top : null,
          overflow: el.scrollWidth - el.clientWidth,
        };
      }));
      await page.evaluate(() => document.fonts.ready);
      const [single] = await measure();
      expect(single).toMatchObject({ width: 760, center: 0, inset: 40, overflow: 0 });
      await ready(page, `/?${address}&right=${encodeURIComponent(address)}`);
      await expect(loaded).toHaveCount(2);
      await page.evaluate(() => document.fonts.ready);
      const check = async (label: string) => {
        const boxes = await measure();
        expect(boxes).toHaveLength(2);
        await page.screenshot({ path: info.outputPath(`${screen}-${label}.png`) });
        for (const box of boxes) {
          expect(box).toMatchObject({ width: box.maxWidth, center: 0, inset: single.inset, top: single.top, overflow: 0 });
        }
      };
      await check("wide");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator("[data-pane-swap]").click();
      await check("swapped");
      for (const [side, x] of [["B", 20], ["A", 1260]] as const) {
        const bar = (await page.locator(".split-divider").boundingBox())!;
        await page.mouse.move(bar.x + bar.width / 2, 300);
        await page.mouse.down();
        await page.mouse.move(x, 300, { steps: 6 });
        await page.mouse.up();
        await expect.poll(() => page.locator(`[data-pane-id=${side}]`).evaluate(el => el.clientWidth)).toBe(360);
        await check(`narrow-${side}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(panel).toHaveCount(1);
      await expect(loaded).toBeVisible();
      expect((await measure())[0]).toMatchObject({ width: 390, center: 0, overflow: 0 });
      await expect(page.locator(".phone-page-head__title")).toBeVisible();
      // What the page holds keeps the same room on both sides.
      const room = await page.locator(screen === "status" ? ".review-status-today" : ".review-card-head").evaluate(el => {
        const box = el.getBoundingClientRect();
        const host = el.closest(".review-panel")!.getBoundingClientRect();
        return { left: box.left - host.left, right: host.right - box.right };
      });
      expect(room.left).toBeGreaterThan(0);
      expect(room.right).toBeCloseTo(room.left, 0);
      await page.screenshot({ path: info.outputPath(`${screen}-phone.png`) });
    } finally {
      await page.goto("about:blank");
      await closeSideBySide(page.request, context);
      await page.request.put("/api/me/prefs/reviewScope", { ...H, data: { value } });
      await page.request.delete(`/api/nodes/${card.id}`, H);
    }
  });
}
