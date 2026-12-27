// A handwritten note in its two stored shapes, for the handwriting journeys.
//   "new"   — what 「手寫」 makes now: a page list (note_pages), strokes in note_ink, on the note's 「手寫」 tab.
//   "older" — notes made before: strokes in ink_data on the 「內容」 tab. Nothing in the app makes one any more, so it is made
//             through the API.
import { expect, type Page } from "@playwright/test";
import { H } from "./helpers";

export type Shape = "new" | "older";
export const SHAPES: readonly Shape[] = ["new", "older"];
export const inkKey = (shape: Shape) => (shape === "new" ? "note_ink" : "ink_data");

export type Stroke = { id: string; points: number[][] };
type InkDoc = {
  version: number;
  strokes: Stroke[];
  erased: Record<string, Array<[number, number]>>;
  page: { width: number };
  morePages?: { pages: Record<string, { doc: InkDoc }> };
};

/** The stored drawing with the strokes of all its pages put together; null when there is none to read. */
export async function storedInk(page: Page, nodeId: string, shape: Shape) {
  const res = await page.request.get(`/api/nodes/${nodeId}/attributes`);
  if (!res.ok()) return null;
  const raw = ((await res.json()) as Array<{ key: string; value: string }>).find((a) => a.key === inkKey(shape))?.value;
  if (!raw) return null;
  const doc = JSON.parse(raw) as InkDoc;
  const sheets = [doc, ...Object.values(doc.morePages?.pages ?? {}).map((p) => p.doc)];
  return {
    version: doc.version,
    width: doc.page.width,
    strokes: sheets.flatMap((s) => s.strokes),
    erased: sheets.flatMap((s) => Object.keys(s.erased)),
  };
}

export const strokeCount = async (page: Page, nodeId: string, shape: Shape) => (await storedInk(page, nodeId, shape))?.strokes.length ?? 0;

/** An older-shape note with an empty drawing, made before the page is opened. */
export async function makeOlderNote(page: Page, title: string): Promise<string> {
  const res = await page.request.post("/api/nodes", { ...H, data: { title, markdown: "" } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  const { id } = (await res.json()) as { id: string };
  const ink = await page.request.put(`/api/nodes/${id}/attributes/ink_data`, {
    ...H, data: { value: JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } }), value_type: "text" },
  });
  expect(ink.ok()).toBe(true);
  return id;
}

/** The note the address names is open on its handwriting surface; a new-shape one on its 「手寫」 tab. */
export async function openedInk(page: Page, shape: Shape): Promise<string> {
  await expect(page.locator(".ink-note")).toBeVisible({ timeout: 15_000 });
  if (shape === "new") await expect(page.getByRole("tab", { name: "Handwriting", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => new URL(page.url()).searchParams.get("node")).not.toBeNull();
  return new URL(page.url()).searchParams.get("node")!;
}

/** Palette → "New handwritten note". */
export async function newFromPalette(page: Page): Promise<string> {
  await page.locator(".palette-trigger").click();
  await page.locator(".palette-input-wrap input").fill(">handwritten");
  const action = page.locator(".palette-item", { hasText: "New handwritten note" });
  await expect(action).toBeVisible();
  await action.click();
  return openedInk(page, "new");
}

/** Sidebar 「＋」 → 「筆記 · 手寫」. */
export async function newFromCreateSheet(page: Page): Promise<string> {
  await page.locator(".obsidian-sidebar").getByRole("button", { name: "Create", exact: true }).click();
  const sheet = page.locator(".create-sheet-popover, .create-sheet-layer").filter({ visible: true });
  await sheet.getByRole("radio", { name: "Note · Handwriting" }).click();
  await sheet.getByRole("button", { name: "Create", exact: true }).click();
  return openedInk(page, "new");
}

/** The open note's row in the sidebar: the name a handwritten note shows (its page has no title above it). */
export const openNoteRow = (page: Page) => page.locator(".obsidian-sidebar .obsidian-page-button.active").first();

/** Renames the open note from its row in the sidebar. */
export async function renameOpenNote(page: Page, title: string) {
  await openNoteRow(page).click({ button: "right" });
  await page.locator(".ctx-menu").getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.locator(".sb-rename-input").fill(title);
  await page.locator(".sb-rename-input").press("Enter");
  await expect(openNoteRow(page)).toContainText(title);
}

/** Drag a polyline with the mouse (pointerType "mouse" → simulated pressure). */
export async function drawStroke(page: Page, points: Array<[number, number]>) {
  await page.mouse.move(points[0][0], points[0][1]);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) {
    await page.mouse.move(x, y, { steps: 8 });
  }
  await page.mouse.up();
}
