import { test, expect, type Browser, type Page } from "@playwright/test";
import { H, ready, BASE } from "./helpers";

// Two devices on one handwriting note: one draws a stroke, the other has the same page open and must see it without reopening it.
//
// MEASURED BY HAND 2026-11-17 (the owner's Galaxy Tab S9 and a computer): the stroke was drawn on one, the other had the page
// open; after more than 30 seconds nothing had appeared, and it showed only after going to another note and back. Typed text
// shows up on the other device in about 2 seconds (multiClientSync.spec.ts, liveUpdates.spec.ts), so the news does arrive; what
// is missing is the open handwriting page taking it up.
//
// Two tests, so the red one cannot be red for the wrong reason:
//   1. (green) the stroke is on the server and the other device's session can read it — the data path works.
//   2. (expected to fail: `test.fail`) the other device's OPEN page draws it. When the product is fixed this test starts to
//      pass, Playwright then reports it as a failure of the expectation, and the `test.fail` line is deleted.
// No fixed waits: every wait is a poll on something the page or the server says, bounded by a timeout.

const STATE = process.env.E2E_STORAGE || "/tmp/pw-auth.json";
/** How many strokes the note's handwriting page holds on the server (attribute `note_ink`, a JSON text; every stroke has "points"). */
async function strokesOnServer(page: Page, nodeId: string): Promise<number> {
  const res = await page.request.get(`/api/nodes/${nodeId}/attributes`);
  if (!res.ok()) return 0;
  const raw = ((await res.json()) as Array<{ key: string; value: string }>).find((a) => a.key === "note_ink")?.value ?? "";
  return (raw.match(/"points"/g) ?? []).length;
}

// The stroke A draws, in page pixels from the page's top-left corner (the same on both devices: same window, same layout).
const STROKE: Array<[number, number]> = [[100, 80], [220, 110], [340, 90]];

/** What a person sees: the share (0..1) of points along the stroke's path that have dark ink within 6 px on `page`'s handwriting page.
 *  Read from a screenshot of the page element, not from the app's own canvases (their size and layers are the app's business). */
async function inkAlongStroke(page: Page): Promise<number> {
  const png = await page.locator(".pagebook-page").first().screenshot();
  return page.evaluate(async ({ base64, stroke }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0);
    const scale = bitmap.width / (document.querySelector(".pagebook-page")?.getBoundingClientRect().width || bitmap.width);
    const dark = (x: number, y: number) => {
      const r = Math.round(6 * scale), cx = Math.round(x * scale), cy = Math.round(y * scale);
      const { data, width } = ctx.getImageData(Math.max(0, cx - r), Math.max(0, cy - r), 2 * r + 1, 2 * r + 1);
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i] + data[i + 1] + data[i + 2] < 300) return width > 0;
      return false;
    };
    const path: Array<[number, number]> = [];
    for (let i = 1; i < stroke.length; i++) for (let t = 0; t < 1; t += 0.1) path.push([stroke[i - 1][0] + (stroke[i][0] - stroke[i - 1][0]) * t, stroke[i - 1][1] + (stroke[i][1] - stroke[i - 1][1]) * t]);
    return path.filter(([x, y]) => dark(x, y)).length / path.length;
  }, { base64: png.toString("base64"), stroke: STROKE });
}

/** A draws the first stroke on a new handwriting note while B already has that page open. Returns what the test needs. */
async function openOnBothThenDrawOnA(browser: Browser) {
  const [ctxA, ctxB] = await Promise.all([browser.newContext({ baseURL: BASE, storageState: STATE }), browser.newContext({ baseURL: BASE, storageState: STATE })]);
  const [a, b] = [await ctxA.newPage(), await ctxB.newPage()];
  // Made over the API (the creation path is not what is tested): a note with its handwriting page.
  await ready(a, "/?view=notes");
  const note = await (await a.request.post("/api/nodes", { ...H, data: { title: `Two devices ink ${Date.now()}`, markdown: "" } })).json() as { id: string };
  const view = await a.request.post(`/api/nodes/${note.id}/views`, { ...H, data: { name: "手寫", layout: "handwriting" } });
  expect(view.ok()).toBeTruthy();
  const open = `/?view=notes&node=${note.id}&lens=editor`;
  await Promise.all([ready(a, open), ready(b, open)]);
  // The note opens on its text; both devices go to the 「手寫」 page and leave it open.
  await Promise.all([a, b].map((page) => page.getByRole("tab", { name: "手寫" }).click()));
  await Promise.all([expect(a.locator(".pagebook-page").first()).toBeVisible({ timeout: 20_000 }), expect(b.locator(".pagebook-page").first()).toBeVisible({ timeout: 20_000 })]);
  // B's page is blank where the stroke will go (a baseline of the measurement itself).
  expect(await inkAlongStroke(b), "B's page has no ink where the stroke will go").toBe(0);

  const box = (await a.locator(".pagebook-page").first().boundingBox())!;
  await a.mouse.move(box.x + STROKE[0][0], box.y + STROKE[0][1]);
  await a.mouse.down();
  for (const [dx, dy] of STROKE.slice(1)) await a.mouse.move(box.x + dx, box.y + dy, { steps: 8 });
  await a.mouse.up();
  await expect.poll(async () => await strokesOnServer(a, note.id), { message: "A's stroke is saved", timeout: 15_000 }).toBe(1);
  // The measurement sees ink where there is ink: A's own page shows the stroke (a positive control; without it a blank B proves nothing).
  await expect.poll(() => inkAlongStroke(a), { message: "A's own page shows the stroke", timeout: 15_000 }).toBeGreaterThanOrEqual(0.9);
  return { a, b, noteId: note.id, close: () => Promise.all([ctxA.close(), ctxB.close()]) };
}

test("a stroke drawn on one device is on the server, and the other device draws it once it reopens the page", async ({ browser }) => {
  const { b, noteId, close } = await openOnBothThenDrawOnA(browser);
  try {
    await expect.poll(async () => await strokesOnServer(b, noteId), { message: "B reads A's stroke", timeout: 15_000 }).toBe(1);
    // Reopening is what the owner had to do. It works: the measurement can see the stroke on B, so a blank B in the next test is the defect.
    await b.reload({ waitUntil: "load" });
    await b.getByRole("tab", { name: "手寫" }).click();
    await expect.poll(() => inkAlongStroke(b), { message: "B draws the stroke after reopening", timeout: 20_000 }).toBeGreaterThanOrEqual(0.9);
  } finally { await close(); }
});

test("a stroke drawn on one device appears on the other device's open page without reopening it", async ({ browser }) => {
  // 2026-11-17, measured by hand: 30 s and more without the stroke; it came only after leaving the note and coming back.
  test.fail(true, "手寫頁開著時，別台畫的一筆不會出現（2026-11-17 實測 30 秒以上）；修好後這個測試會通過，到時刪掉這一行");
  const { b, close } = await openOnBothThenDrawOnA(browser);
  try {
    // Bounded by 20 s: the typed-text path on the same pair of devices takes about 2 s.
    await expect.poll(() => inkAlongStroke(b), { message: "B's open page draws A's stroke", timeout: 20_000 }).toBeGreaterThanOrEqual(0.9);
  } finally { await close(); }
});
