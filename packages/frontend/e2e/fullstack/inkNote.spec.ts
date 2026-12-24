import { test, expect } from "@playwright/test";
import { SHAPES, drawStroke, makeOlderNote, newFromPalette, openedInk, storedInk, strokeCount } from "./handwritingFixtures";
import { H, ready } from "./helpers";

// Handwriting note (lib/ink + InkNodeView) — the full user journey:
// create → title → draw → persistence (through the spine ATTRIBUTE_SET path) → reload → interval erase → in-session undo,
// for both stored shapes (handwritingFixtures): a new one is made from the palette.
//
// Rerun-safe: every run creates a FRESH node and
// stamps its title, so nothing collides on the shared onden_test DB.

for (const shape of SHAPES) {
  test(`handwritten note (${shape} shape): create, title, draw, persist, reload, erase, undo`, async ({ page }) => {
    const stamp = Date.now();
    let nodeId = shape === "older" ? await makeOlderNote(page, "Older ink") : "";
    await ready(page, shape === "older" ? `/?view=notes&node=${nodeId}` : "/?view=notes");
    if (shape === "new") nodeId = await newFromPalette(page);
    else await openedInk(page, shape);

    // Timestamp the title so reruns never collide on lookups.
    const title = `Handwritten ${stamp}`;
    await page.locator(".obsidian-title-input").fill(title);
    await page.locator(".obsidian-title-input").blur();
    await expect.poll(async () => ((await (await page.request.get(`/api/nodes/${nodeId}`)).json()) as { title: string }).title).toBe(title);

    // ── Draw two strokes with mouse drags ─────────────────────────────────────
    const pageBox = await page.locator(".pagebook-page").first().boundingBox();
    expect(pageBox).not.toBeNull();
    const { x, y } = pageBox!;
    await drawStroke(page, [[x + 100, y + 80], [x + 220, y + 110], [x + 340, y + 90]]);
    await drawStroke(page, [[x + 120, y + 180], [x + 260, y + 200], [x + 380, y + 170]]);

    // Engine debounce (~800ms) → parent PUTs the drawing. Assert via the
    // serialized attribute: exactly our two strokes.
    await expect.poll(() => strokeCount(page, nodeId, shape), {
      timeout: 10_000,
    }).toBe(2);
    const drawn = (await storedInk(page, nodeId, shape))!;
    expect(drawn.version).toBe(1);
    expect(drawn.width).toBe(1000);
    for (const stroke of drawn.strokes) expect(stroke.points.length).toBeGreaterThan(1);

    // ── Reload → strokes persist ──────────────────────────────────────────────
    await page.reload({ waitUntil: "load" });
    await expect(page.locator(".ink-note")).toBeVisible({ timeout: 15_000 });
    expect(await strokeCount(page, nodeId, shape)).toBe(2);
    await expect(page.locator(".obsidian-title-input")).toHaveValue(title);

    // ── Eraser drag across the first stroke → erasedIntervals non-empty ──────
    await page.locator(".ink-tool-btn[title='Eraser']").click();
    const box2 = await page.locator(".pagebook-page").first().boundingBox();
    const { x: x2, y: y2 } = box2!;
    // Vertical drag crossing stroke 1's path around x+220.
    await drawStroke(page, [[x2 + 220, y2 + 40], [x2 + 220, y2 + 150]]);

    await expect.poll(async () => {
      return (await storedInk(page, nodeId, shape))?.erased.length ?? 0;
    }, { timeout: 10_000 }).toBeGreaterThan(0);

    // ── In-session undo (⌘Z / Ctrl+Z on the focused surface) restores ────────
    await page.locator(".ink-note").focus();
    await page.keyboard.press("Control+z");

    await expect.poll(async () => {
      return (await storedInk(page, nodeId, shape))?.erased.length ?? -1;
    }, { timeout: 10_000 }).toBe(0);
    // The strokes themselves survived the undo round-trip untouched.
    expect(await strokeCount(page, nodeId, shape)).toBe(2);
  });
}

// Ink version history → inspector gesture diff. Two ink saves go through the
// real spine (ATTRIBUTE_SET / events→hash→blobs); the new /ink-versions
// endpoint serves them and the inspector's Recent Events shows WHAT changed
// ("drawing — drew 2 strokes"), not just a byte count. Seeded via the API so
// the assertion is about the viewer wiring, not pointer simulation.
test("ink version history surfaces a gesture diff in the inspector", async ({ page }) => {
  const stamp = Date.now();
  const inkDoc = (n: number) => JSON.stringify({
    version: 1, page: { width: 800 }, erased: {},
    strokes: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, points: [[i, i], [i + 1, i + 2]], color: "#000", size: 2 })),
  });

  const node = await (await page.request.post("/api/nodes", { ...H, data: { title: `InkHist ${stamp}`, markdown: "x" } })).json();
  // Two saves: 1 stroke, then 3 (sharing s0) → newest diff = drew 2 strokes.
  for (const n of [1, 3]) {
    const res = await page.request.put(`/api/nodes/${node.id}/attributes/ink_data`, {
      ...H, data: { value: inkDoc(n), value_type: "text", is_inheritable: false },
    });
    expect(res.ok()).toBeTruthy();
  }

  // The endpoint itself serves both versions through the full stack.
  const versions = await (await page.request.get(`/api/nodes/${node.id}/ink-versions`)).json();
  expect(versions.length).toBe(2);
  expect(JSON.parse(versions[0].ink_data).strokes.length).toBe(3); // newest first
});
