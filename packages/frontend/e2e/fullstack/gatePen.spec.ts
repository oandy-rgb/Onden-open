import { test, expect, type Page } from "@playwright/test";
import { createAgent, ready, H } from "./helpers";
import { newFromPalette, storedInk, strokeCount } from "./handwritingFixtures";

// A pen stroke on the membership gate while it is still see-through is kept and saved once the check passes
// (lib/gateStrokes): on the whiteboard, a handwriting page and a PDF page. The check is raised by a membership change
// (an agent joining the shared space) and held by not answering its sync requests.

/** Raise the gate and keep it up until the returned call. */
async function holdCheck(page: Page, stamp: string): Promise<() => Promise<void>> {
  let open!: () => void;
  const held = new Promise<void>((resolve) => { open = resolve; });
  await page.route("**/api/sync/membership**", async (route) => { await held; await route.continue(); });
  await createAgent(page.request, `gate-pen-${stamp}`);
  await expect(page.locator(".membership-gate")).toBeAttached({ timeout: 20_000 });
  return async () => {
    open();
    await expect(page.locator(".membership-gate")).toHaveCount(0, { timeout: 20_000 });
  };
}

async function draw(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 30, { steps: 8 });
}

/** One stroke wholly behind the gate, and one the pen still holds when it lifts. */
async function drawAcrossTheCheck(page: Page, stamp: string, x: number, y: number) {
  const lift = await holdCheck(page, stamp);
  await draw(page, x, y);
  await page.mouse.up();
  await draw(page, x, y + 60);
  await lift();
  await page.mouse.move(x + 200, y + 100, { steps: 8 });
  await page.mouse.up();
}

const strokesOf = async (page: Page, nodeId: string, key: string): Promise<Array<{ points: number[][] }>> => {
  const attrs = (await (await page.request.get(`/api/nodes/${nodeId}/attributes`)).json()) as Array<{ key: string; value: string }>;
  const raw = attrs.find((a) => a.key === key)?.value;
  if (!raw) return [];
  const doc = JSON.parse(raw) as { strokes?: Array<{ points: number[][] }>; units?: { pages: Record<string, { doc: { strokes: Array<{ points: number[][] }> } }> } };
  return doc.strokes ?? Object.values(doc.units?.pages ?? {}).flatMap((p) => p.doc.strokes);
};

test.beforeEach(({ browserName }) => { test.skip(browserName !== "chromium", "chromium-scoped like the other ink specs"); });

test("whiteboard: strokes made while access is checked are kept", async ({ page }) => {
  const stamp = `${Date.now()}`;
  const board = (await (await page.request.post("/api/canvases", { ...H, data: { title: `GatePen ${stamp}` } })).json()) as { id: string };
  await ready(page, `/?view=notes&node=${board.id}&lens=canvas`);
  const layer = page.locator(".canvas-ink-layer");
  await expect(async () => {
    if (!(await page.locator(".canvas-ink-toolbar").isVisible())) await page.keyboard.press("p");
    await expect(page.locator(".canvas-ink-toolbar")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  const box = (await layer.boundingBox())!;
  await drawAcrossTheCheck(page, stamp, box.x + box.width / 2 - 100, box.y + box.height / 2 - 60);
  await expect.poll(async () => (await strokesOf(page, board.id, "board_ink")).length, { timeout: 10_000 }).toBe(2);
});

test("handwriting page: strokes made while access is checked are kept", async ({ page }) => {
  const stamp = `${Date.now()}`;
  await ready(page, "/?view=notes");
  const nodeId = await newFromPalette(page);
  const box = (await page.locator(".pagebook-page").first().boundingBox())!;
  await drawAcrossTheCheck(page, stamp, box.x + 100, box.y + 80);
  await expect.poll(() => strokeCount(page, nodeId, "new"), { timeout: 10_000 }).toBe(2);
  expect((await storedInk(page, nodeId, "new"))!.strokes.every((s) => s.points.length > 2)).toBe(true);
});

test("PDF page: strokes made while access is checked are kept", async ({ page }) => {
  const stamp = `${Date.now()}`;
  const node = (await (await page.request.post("/api/nodes", { ...H, data: { title: `GatePen PDF ${stamp}`, markdown: "" } })).json()) as { id: string };
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<<>>>>endobj\nxref\n0 4\n0000000000 65535 f\n0000000009 00000 n\n0000000052 00000 n\n0000000101 00000 n\ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n178\n%%EOF").toString("base64");
  expect((await page.request.put(`/api/nodes/${node.id}/attributes/pdf_url`, { ...H, data: { value: `data:application/pdf;base64,${pdf}`, value_type: "text" } })).ok()).toBeTruthy();
  await ready(page, `/?view=notes&node=${node.id}`);
  const sheet = page.locator(".pdf-node-content [data-page-key]").first();
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-ink-tool="pen"]').click();
  const box = (await sheet.boundingBox())!;
  await drawAcrossTheCheck(page, stamp, box.x + 80, box.y + 80);
  await expect.poll(async () => (await strokesOf(page, node.id, "ink_data")).length, { timeout: 10_000 }).toBe(2);
});
