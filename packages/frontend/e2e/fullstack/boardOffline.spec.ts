// The board writer loads with the board's screens, not at boot (lib/data boardWriterDoor). What that must not change:
// a board opened with no network keeps a moved card and sends it once back; a new board and a card added to it work; and
// what another tab changes shows on the open board.
import { test, expect, type Page } from "@playwright/test";
import { H, ready, seedLayout, expectOfflineReady, copySaved } from "./helpers";

type Card = { nodeId: string; x: number; y: number };
const cardsOf = async (page: Page, board: string): Promise<Card[]> =>
  (await (await page.request.get(`/api/canvases/${board}`, H)).json()).data.nodes;
const note = async (page: Page, title: string): Promise<string> =>
  (await (await page.request.post("/api/nodes", { ...H, data: { title, markdown: `${title} body` } })).json()).id;
const card = (page: Page, title: string) => page.locator(`.react-flow__node:has-text("${title}")`);

async function drag(page: Page, title: string, dx: number, dy: number) {
  const box = (await card(page, title).boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + 14 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 5 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 });
  await page.mouse.up();
}

test("a card moved on a board opened offline is kept and sent", async ({ page, context }) => {
  const stamp = Date.now();
  const first = await note(page, `Offline card ${stamp}`);
  const board = (await (await page.request.post("/api/canvases", { ...H, data: { title: `Offline board ${stamp}` } })).json()).id;
  await seedLayout(page.request, board, { ...H, data: { data: { nodes: [{ nodeId: first, x: 80, y: 80, width: 240 }], edges: [] } } });

  // Online once, so the device holds the workspace, the board and the code.
  await ready(page, `/?view=notes&node=${board}`);
  await expect(card(page, `Offline card ${stamp}`)).toBeVisible({ timeout: 30_000 });
  await expectOfflineReady(page);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => copySaved(page), { timeout: 20_000 }).toBe(true);

  await context.setOffline(true);
  await page.reload({ waitUntil: "load" });
  await expect(card(page, `Offline card ${stamp}`)).toBeVisible({ timeout: 30_000 });
  const before = (await card(page, `Offline card ${stamp}`).boundingBox())!;
  await drag(page, `Offline card ${stamp}`, 160, 120);
  await expect.poll(async () => (await card(page, `Offline card ${stamp}`).boundingBox())!.x - before.x).toBeGreaterThan(60);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(async () => (await cardsOf(page, board)).find((c) => c.nodeId === first)!.x, { timeout: 30_000 }).toBeGreaterThan(100);
});

test("another tab's change shows on the open board, and a note is added to it from the board", async ({ page, context }) => {
  const stamp = Date.now();
  const first = await note(page, `Here card ${stamp}`);
  await note(page, `Added card ${stamp}`);
  const board = (await (await page.request.post("/api/canvases", { ...H, data: { title: `Two tabs ${stamp}` } })).json()).id;
  await seedLayout(page.request, board, { ...H, data: { data: { nodes: [{ nodeId: first, x: 80, y: 80, width: 240 }], edges: [] } } });

  await ready(page, `/?view=notes&node=${board}`);
  await expect(card(page, `Here card ${stamp}`)).toBeVisible({ timeout: 30_000 });
  const other = await context.newPage();
  await ready(other, `/?view=notes&node=${board}`);
  await expect(card(other, `Here card ${stamp}`)).toBeVisible({ timeout: 30_000 });

  await other.locator('button[title="Add existing note"]').click();
  await other.locator(".canvas-add-popover input").fill(`Added card ${stamp}`);
  await other.locator(".canvas-add-item", { hasText: `Added card ${stamp}` }).click();
  await expect(card(other, `Added card ${stamp}`)).toBeVisible({ timeout: 15_000 });
  await expect(card(page, `Added card ${stamp}`)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await cardsOf(page, board)).length).toBe(2);
});
