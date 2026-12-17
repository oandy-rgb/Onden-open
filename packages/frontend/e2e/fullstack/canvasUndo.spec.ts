// P0-5 canvas undo + 縮放定位: ⌘Z restores a dragged card's position; the
// canvas viewport (zoom/pan) survives switching away and back.
import { test, expect, type Page } from "@playwright/test";
import { ready, seedLayout, H } from "./helpers";


async function makeNode(page: Page, title: string) {
  return (await page.request.post("/api/nodes", { ...H, data: { title, markdown: `${title} body` } })).json();
}
async function makeCanvas(page: Page, title: string, entries: Array<{ nodeId: string; x: number; y: number }>) {
  const canvas = await (await page.request.post("/api/canvases", { ...H, data: { title } })).json();
  await seedLayout(page.request, canvas.id, { ...H, data: { data: { nodes: entries.map((e) => ({ ...e, width: 240 })), edges: [] } } });
  return canvas as { id: string };
}
async function openCanvas(page: Page, canvasId: string) {
  await ready(page, `/?view=notes&node=${canvasId}`);
  await page.locator(".react-flow__node").first().waitFor({ timeout: 30_000 });
}

// NB: the ⌘Z undo STACK is covered by unit tests (useCanvasUndo.test.tsx) —
// simulating a ReactFlow mouse drag is explicitly avoided in this suite
// ("NO fragile ReactFlow drag", canvasInteractions.spec.ts).

test("canvas viewport (zoom/pan) survives switching away and back", async ({ page }) => {
  const stamp = Date.now();
  const a = await makeNode(page, `VpCard ${stamp}`);
  const other = await makeNode(page, `VpOther ${stamp}`);
  const cv = await makeCanvas(page, `Viewport ${stamp}`, [{ nodeId: a.id, x: 60, y: 60 }]);
  await openCanvas(page, cv.id);

  // The opening fit can already have a stash. Wait for each move-end to
  // persist a smaller zoom that matches the visible board before leaving.
  const viewport = () => page.evaluate((id) => {
    const raw = window.sessionStorage.getItem(`onden.canvasViewport.${id}`);
    const el = document.querySelector<HTMLElement>(".react-flow__viewport");
    return { saved: raw ? (JSON.parse(raw) as { zoom: number }).zoom : null,
      visible: el ? new DOMMatrixReadOnly(getComputedStyle(el).transform).a : 0 };
  }, cv.id);
  const settledBelow = async (previous: number) => {
    let zoom = 0;
    await expect.poll(async () => {
      const { saved, visible } = await viewport();
      zoom = saved ?? 0;
      return zoom > 0 && zoom < previous && Math.abs(zoom - visible) < 0.0001;
    }).toBe(true);
    return zoom;
  };
  let zoomBefore = await settledBelow(Infinity);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Zoom out", exact: true }).click();
    zoomBefore = await settledBelow(zoomBefore);
  }

  // Switch to a plain note, then back to the canvas.
  await ready(page, `/?view=notes&node=${other.id}`);
  await page.locator(".cm-content").waitFor();
  await openCanvas(page, cv.id);

  // The restored viewport matches the stash (a re-fit would land elsewhere).
  await expect.poll(async () => (await viewport()).visible).toBeCloseTo(zoomBefore, 3);
});
