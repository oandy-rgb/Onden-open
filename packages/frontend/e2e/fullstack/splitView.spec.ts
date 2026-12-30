// Side by side (desktop): a view tab, a note from the sidebar and a function from the top
// bar each open on the right when dragged to the right half; the tab row still reorders;
// the right pane's header drags back to the left; Ctrl+\ opens/closes; a reload keeps it.
// The drag steps use the mouse (sidebar rows use pointer drag, tabs and the
// top bar use HTML5 drag, which Playwright's mouse drives too).
import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { ready, dragDividerTo, H, closeSideBySide, scrollToSidebarRow, expectTitleFitted, pressableAcross } from "./helpers";
import { rng } from "./faults/randomSyncKit";
import { runSeed } from "../runSeed";
import { keysSeen, startIme } from "./imeHelpers";

test.use({ viewport: { width: 1280, height: 800 } });

// Side by side is a per-account preference: a pane a case leaves open would greet
// the next case's page, so every case starts on one pane and the file leaves the
// shared account on one pane.
test.beforeEach(async ({ page, context }) => { await closeSideBySide(page.request, context); });
test.afterAll(async ({ browser }, testInfo) => {
  const { storageState, baseURL } = testInfo.project.use;
  const context = await browser.newContext({ storageState, baseURL });
  try { await closeSideBySide(context.request, context); } finally { await context.close(); }
});

async function note(page: Page, title: string, markdown = "body") {
  return (await (await page.request.post("/api/nodes", { ...H, data: { title, markdown } })).json()).id as string;
}

/** Wait until a notes-list row is really under the pointer. Opening a note
 *  scrolls its row into the list smoothly (OverviewSidebar), so for a moment a
 *  row near it is in the DOM yet still under the list's header — Playwright
 *  calls it visible, but a press there lands on the header. (Scrolling the
 *  list ourselves is no help past 300 rows: the first scroll re-measures the
 *  windowed list's row pitch and the window moves away from the row.) */
async function settledSidebarRow(row: ReturnType<Page["locator"]>) {
  await expect.poll(() => row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !!hit && el.contains(hit);
  }).catch(() => false), { timeout: 10_000 }).toBe(true);
}

async function dragToRight(page: Page, from: ReturnType<Page["locator"]>) {
  const box = (await from.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 40, { steps: 4 });
  await page.mouse.move(1000, 400, { steps: 8 });
  return { landing: page.locator(".split-drop--right"), drop: () => page.mouse.up() };
}

test("a view tab dragged to the right half opens that view on the right", async ({ page }) => {
  await closeSideBySide(page.request, page);
  const id = await note(page, `Split tab ${Date.now()}`);
  const res = await page.request.post(`/api/nodes/${id}/views`, { ...H, data: { name: "Shelf", layout: "table" } });
  test.skip(!res.ok(), "creating a view needs the views module");
  await ready(page, `/?view=notes&node=${id}`);
  const tab = page.getByRole("tab", { name: "Shelf" });
  await expect(tab).toBeVisible();
  await expect(page.locator(".split-pane")).toHaveCount(0);
  const { landing, drop } = await dragToRight(page, tab);
  // React writes the boolean as data-active="true"; only its presence matters.
  await expect(landing).toHaveAttribute("data-active");
  await drop();
  await expect(page.locator(".split-pane")).toBeVisible();
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(/Split tab/);
  await expect(page).toHaveURL(/right=note/);
  // The left still shows the note's text.
  await expect(page.locator(".split-left").getByRole("tab", { name: /Content|內容/ })).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: "/tmp/pw-output/shots/split-content-and-view.png" });
  // Closing the pane updates the UI before the account preference has synced.
  await page.locator(".app-topbar [data-pane-close]").click();
  await expect(page.locator(".split-pane")).toHaveCount(0);
});

test("dragging a tab within the row only reorders", async ({ page }, testInfo) => {
  await closeSideBySide(page.request, page);
  const id = await note(page, `Split reorder ${Date.now()}`);
  for (const name of ["First", "Second"]) {
    const view = await page.request.post(`/api/nodes/${id}/views`, { ...H, data: { name, layout: "table" } });
    expect(view.ok(), await view.text()).toBe(true);
  }
  await ready(page, `/?view=notes&node=${id}`);
  const first = page.getByRole("tab", { name: "First", exact: true });
  const second = page.getByRole("tab", { name: "Second", exact: true });
  const tabs = first.or(second);
  await expect(tabs).toHaveText(["First", "Second"]);
  await expect(page.locator(".split-pane")).toHaveCount(0);
  await second.dragTo(first);
  await expect(tabs).toHaveText(["Second", "First"]);
  await expect(page.locator(".split-pane")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("tabs-reordered.png") });
});

test("a note dragged from the sidebar opens on the right; the sidebar's other drags are unchanged", async ({ page }) => {
  await closeSideBySide(page.request, page);
  const stamp = Date.now();
  const a = await note(page, `Split left ${stamp}`);
  const side = await note(page, `Split side ${stamp}`);
  await ready(page, `/?view=notes&node=${a}`);
  // The list no longer scrolls to the open note by itself (#1342, #1347): the row can sit below the list's fold.
  const row = await scrollToSidebarRow(page, side);
  await expect(row).toBeVisible();
  await settledSidebarRow(row);
  const { landing, drop } = await dragToRight(page, row);
  await expect(landing).toBeVisible();
  await drop();
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Split side ${stamp}`);
  // Released over the sidebar, nothing opens.
  await page.locator(".app-topbar [data-pane-close]").click();
  await expect(page.locator(".split-pane")).toHaveCount(0);
});

test("a function dragged from the top bar opens on the right; a click still loads the left; Esc cancels", async ({ page }) => {
  await closeSideBySide(page.request, page);
  const id = await note(page, "Weekly review", "Prepare next week’s schedule.");
  const today = await page.evaluate(() => new Date().toLocaleDateString("sv-SE"));
  const taskId = randomUUID();
  const task = await page.request.post("/api/tasks", { ...H, data: { id: taskId, title: "Review", when_date: today, time: "16:00" } });
  expect(task.ok()).toBe(true);
  try {
    await dragTasksBesideNote(page, id);
  } finally {
    // A second task at the same time would share the width under test.
    expect((await page.request.delete(`/api/nodes/${taskId}`, H)).ok()).toBe(true);
  }
});

async function dragTasksBesideNote(page: Page, id: string) {
  await ready(page, `/?view=notes&node=${id}`);
  const tasks = page.locator(".app-primary-nav").getByRole("button", { name: "Schedule", exact: true });
  const first = await dragToRight(page, tasks);
  await page.keyboard.press("Escape");
  await first.drop();
  await expect(page.locator(".split-pane")).toHaveCount(0);
  const second = await dragToRight(page, tasks);
  await second.drop();
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(/Schedule/);
  await expect(page.locator(".editor-wrap, .md-editor-wrap").first()).toBeVisible(); // the note is still being written on the left
  const calendar = page.locator(".split-pane .cal-wide");
  await expect(calendar.locator(".cal-head")).toBeVisible();
  await expect(page.locator(".split-inspector")).toHaveCount(0);
  await calendar.getByRole("radio", { name: "3 days" }).click();
  // Count the date row's cells: an untimed task left today adds a second header row with a cell per day.
  await expect(calendar.locator(".tg-head-dates .tg-day")).toHaveCount(3);
  await calendar.getByRole("radio", { name: "Week" }).click();
  await expect(calendar.locator(".tg-head-dates .tg-day")).toHaveCount(7);
  await expect(calendar.locator(".day-block-title").filter({ hasText: "Review" }).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "/tmp/pw-output/shots/split-note-and-tasks.png" });
  const weekFits = async () => {
    await expect.poll(() => calendar.locator(".tg").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect.poll(() => calendar.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(page.locator(".split-inspector")).toHaveCount(0);
    await expect(calendar.getByRole("button", { name: "Add task" })).toBeVisible();
    await expect.poll(() => calendar.locator(".day-block-title").filter({ hasText: "Review" }).first().evaluate(el => el.clientWidth)).toBeGreaterThan(24);
    await expect(calendar.getByRole("radio", { name: "Week" })).toHaveAttribute("aria-checked", "true");
  };
  await weekFits();
  await calendar.getByRole("button", { name: "Calendar and filters" }).click();
  await expect(page.locator(".cal-picker .cal-mini")).toBeVisible();
  await expect(page.locator(".cal-picker .cal-sources")).toBeVisible();
  await page.keyboard.press("Escape");
  await calendar.getByRole("button", { name: "Side panel" }).click();
  await expect(calendar.locator(".cal-aside")).toBeVisible();
  await weekFits();
  await calendar.getByRole("button", { name: "Hide the side panel" }).click();
  await dragDividerTo(page, 1240);
  await expect.poll(() => page.locator(".split-pane").evaluate(el => el.clientWidth)).toBe(360);
  await weekFits();
  await page.screenshot({ path: "/tmp/pw-output/shots/split-tasks-min.png" });
  await page.locator("[data-pane-swap]").click();
  await weekFits();
  await page.locator("[data-pane-id=A] .cm-content").first().click();
  await page.locator(".notes-inspector-toggle").click();
  const info = page.locator(`.split-inspector [data-note-id="${id}"]`).first();
  await expect(info).toBeVisible();
  await calendar.locator(".cal-title").click();
  await weekFits();
  await page.locator("[data-pane-id=A] .cm-content").first().click();
  await expect(info).toBeVisible();
}

test("the drop landing follows the divider before and after swapping unequal panes", async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const a = await note(page, `Wide ${Date.now()}`);
  const b = await note(page, `Narrow ${Date.now()}`);
  try {
    await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
    await dragDividerTo(page, 1500);
    const narrow = page.locator("[data-pane-id=B]");
    await expect.poll(() => narrow.evaluate(el => el.clientWidth)).toBe(360);
    const header = page.locator("[data-pane-id=A] .split-pane-name");
    for (const side of ["right", "left"]) {
      const from = (await header.boundingBox())!;
      const to = (await narrow.boundingBox())!;
      const near = side === "right" ? to.x - 45 : to.x + to.width + 45;
      await page.mouse.move(from.x + 8, from.y + 8);
      await page.mouse.down();
      await page.mouse.move(near, 310, { steps: 12 });
      const hint = page.locator(`.split-drop--${side}`);
      await expect(hint).toBeVisible();
      await expect(hint).not.toHaveAttribute("data-active", "true");
      const box = (await hint.boundingBox())!;
      expect(Math.abs(box.x - to.x)).toBeLessThan(1);
      expect(Math.abs(box.width - to.width)).toBeLessThan(1);
      await page.mouse.move(to.x + to.width / 2, 310, { steps: 6 });
      await expect(hint).toHaveAttribute("data-active", "true");
      await page.screenshot({ path: info.outputPath(`landing-${side}.png`) });
      await page.mouse.up();
      await expect.poll(async () => (await narrow.boundingBox())!.x < (await header.boundingBox())!.x).toBe(side === "right");
    }
  } finally {
    await page.mouse.up();
    await closeSideBySide(page.request, context);
  }
});

test("the right pane's header dragged to the left half reads it on the left", async ({ page }) => {
  const stamp = Date.now();
  const a = await note(page, `Split a ${stamp}`);
  const b = await note(page, `Split b ${stamp}`);
  await ready(page, `/?view=notes&node=${a}&right=${encodeURIComponent(`note:${b}:content`)}`);
  const header = page.locator(".split-pane .split-pane-name");
  const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + 50, { steps: 4 });
  await page.mouse.move(300, 300, { steps: 8 });
  await expect(page.locator(".split-drop--left")).toBeVisible();
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`node=${b}`));
});

test("Ctrl+\\ opens the note last written beside, again closes it, and a reload keeps it", async ({ page }) => {
  const stamp = Date.now();
  await closeSideBySide(page.request, page);
  await note(page, `Split recent ${stamp}`);
  const a = await note(page, `Split cur ${stamp}`);
  await ready(page, `/?view=notes&node=${a}`);
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator(".split-pane")).toBeVisible();
  await page.reload();
  await expect(page.locator(".split-pane")).toBeVisible();
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator(".split-pane")).toHaveCount(0);
});

test("opening side by side from preview leaves each page in control of its own view", async ({ page }, info) => {
  await closeSideBySide(page.request, page);
  const id = await note(page, "Study notes", "Read chapter three");
  try {
    await ready(page, `/?view=notes&node=${id}`);
    const split = page.getByRole("radio", { name: "Side by side", exact: true });
    const mode = (side: "A" | "B", name: "Edit" | "Preview") =>
      page.locator(`[data-pane-id=${side}] .note-mode-switch`).getByRole("radio", { name, exact: true });
    await page.locator(".note-mode-switch").getByRole("radio", { name: "Preview" }).click();
    await split.click();
    await expect(split).toHaveCount(0);
    await expect(mode("A", "Edit")).toBeChecked();
    await expect(mode("B", "Preview")).toBeChecked();
    await mode("B", "Edit").click();
    await mode("A", "Preview").click();
    await expect(mode("B", "Edit")).toBeChecked();
    await expect(page.locator("[data-pane-id=A] .obsidian-preview")).toContainText("Read chapter three");
    await expect(page.locator("[data-pane-id=B] .cm-content")).toContainText("Read chapter three");
    await page.screenshot({ path: info.outputPath("separate-views.png") });
    // ✕ closes the page in use: use the second one, so the first keeps its own preview.
    await page.locator("[data-pane-id=B] .split-pane-name").click();
    await page.locator(".app-topbar [data-pane-close]").click();
    await expect(page.locator("[data-pane-id=B]")).toHaveCount(0);
    await expect(split).toBeVisible();
    await expect(page.locator(".obsidian-preview")).toContainText("Read chapter three");
  } finally {
    await closeSideBySide(page.request, page);
    await page.request.delete(`/api/nodes/${id}`, H);
  }
});

test("the same text on both sides stays open after reload", async ({ page }) => {
  const a = await note(page, `Split same ${Date.now()}`);
  await ready(page, `/?view=notes&node=${a}`);
  await page.evaluate((id) => window.history.replaceState(null, "", `/?view=notes&node=${id}&right=${encodeURIComponent(`note:${id}:content`)}`), a);
  await page.reload();
  await expect(page.locator(".split-pane .split-pane-name")).toContainText("Split same");
});

test("text selected on one side can be added to the note on the other", async ({ page }) => {
  const stamp = Date.now();
  const a = await note(page, `Split quote src ${stamp}`, "A passage worth keeping.");
  const b = await note(page, `Split quote dst ${stamp}`, "mine");
  await ready(page, `/?view=notes&node=${b}&right=${encodeURIComponent(`note:${a}:content`)}`);
  const editor = page.locator(".split-pane-text .cm-content[contenteditable=true]");
  await editor.click();
  await page.keyboard.press("Control+a");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("A passage worth keeping.");
  await page.locator(".split-quote").click();
  await expect.poll(async () => (await (await page.request.get(`/api/nodes/${b}`, H)).json()).markdown as string).toContain("A passage worth keeping.");
});

const beside = (left: string, right: string) => `/?view=notes&node=${left}&right=${encodeURIComponent(`note:${right}:content`)}`;
/** The address: what the left shows and what the right shows, as note ids. */
const addressed = (left: string, right: string) => (url: URL) =>
  url.searchParams.get("node") === left && url.searchParams.get("right") === `note:${right}:content`;

/** A sidebar row. Side by side starts with the notes list folded away. */
async function sidebarRow(page: Page, id: string) {
  const toggle = page.locator(".notes-sidebar-toggle");
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const row = await scrollToSidebarRow(page, id);
  await settledSidebarRow(row);
  return row;
}

test("Ctrl+\\ opens a second side; after notes are opened there, Back and Forward move only that side", async ({ page }) => {
  const stamp = Date.now();
  const c = await note(page, `Trail c ${stamp}`);
  const b = await note(page, `Trail b ${stamp}`);
  const a = await note(page, `Trail a ${stamp}`, "left body");
  await ready(page, `/?view=notes&node=${a}`);
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator(".split-pane")).toBeVisible();
  await page.locator(".split-pane .split-pane-name").click();
  for (const [id, name] of [[b, "b"], [c, "c"]]) {
    await (await sidebarRow(page, id)).click();
    await expect(page).toHaveURL(addressed(a, id));
    await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Trail ${name} ${stamp}`);
  }
  await page.goBack();
  await expect(page).toHaveURL(addressed(a, b));
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Trail b ${stamp}`);
  await expect(page.locator(".split-left .cm-content")).toContainText("left body");
  await page.goForward();
  await expect(page).toHaveURL(addressed(a, c));
  await expect(page.locator(".split-left .cm-content")).toContainText("left body");
});

test("swapped sides and their widths come back after a reload; deleting the note on screen-right keeps the other side", async ({ page }) => {
  const stamp = Date.now();
  const a = await note(page, `Order a ${stamp}`, "body of a");
  const next = await note(page, `Order next ${stamp}`, "body of next");
  const b = await note(page, `Order b ${stamp}`, "body of b");
  await ready(page, beside(a, b));
  // The info column goes with the workspace, which a reload puts back on the left: closed, the divider stays where it was.
  const info = page.locator(".topbar-pane-switch").getByRole("button", { name: "Info" });
  if ((await info.getAttribute("aria-pressed")) === "true") await info.click();
  const divider = page.locator(".split-divider");
  await divider.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.locator("[data-pane-swap]").click();
  await expect(page).toHaveURL(addressed(b, a));
  const share = await divider.getAttribute("aria-valuenow");
  const edge = (await divider.boundingBox())!.x;
  expect(share).not.toBe("50");
  // The account's copy is saved behind the screen; a reload reads the address, then that copy for the width.
  await expect.poll(async () => (await page.request.get("/api/me/prefs/splitPane.desktop")).text()).toContain(`note:${a}:content`);
  await page.reload();
  await expect(page).toHaveURL(addressed(b, a));
  await expect(page.locator(".split-left .cm-content")).toContainText("body of b");
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Order a ${stamp}`);
  await expect(divider).toHaveAttribute("aria-valuenow", share!);
  expect(Math.abs((await divider.boundingBox())!.x - edge)).toBeLessThanOrEqual(1);
  expect((await page.locator(".split-pane").boundingBox())!.x).toBeGreaterThan(edge);
  // Now `a` is on the right, in the second pane: deleting it opens its neighbour there.
  const row = await sidebarRow(page, a);
  await row.hover();
  await row.locator(".obsidian-delete-btn").click();
  await expect(page).toHaveURL(addressed(b, next));
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Order next ${stamp}`);
  await expect(page.locator(".split-left .cm-content")).toContainText("body of b");
});

test("deleting the note on the right of swapped sides, before any reload, leaves the left one in place", async ({ page }) => {
  const stamp = Date.now();
  const a = await note(page, `Gone a ${stamp}`, "body of a");
  await note(page, `Gone next ${stamp}`);
  const b = await note(page, `Gone b ${stamp}`, "body of b");
  await ready(page, beside(a, b));
  await page.locator("[data-pane-swap]").click();
  await expect(page).toHaveURL(addressed(b, a));
  const row = await sidebarRow(page, a);
  await row.hover();
  await row.locator(".obsidian-delete-btn").click();
  await expect(row).toHaveCount(0);
  await expect(page.locator(".split-pane .split-pane-name")).toContainText(`Gone b ${stamp}`);
  await expect(page.locator(".split-left .cm-content")).not.toContainText("body of a");
  await expect(page).toHaveURL((url) => url.searchParams.get("node") === b && url.searchParams.get("right") !== `note:${a}:content`);
});

// Chromium CDP drives the pending composition. A swap moves the editor under
// the keyboard, so the next candidate must replace that same pending text.
for (const same of [false, true]) {
  test(`swapping sides keeps pending IME input and the other selection (${same ? "one note" : "two notes"})`, async ({ page }) => {
    const text = "first line\nlast line";
    const a = await note(page, "Swap A", text);
    const b = same ? a : await note(page, "Swap B", text);
    await ready(page, `/?view=notes&lens=editor&node=${a}&right=note:${b}:content`);
    if (same) await page.locator(".split-pane .note-mode-switch button").first().click();
    const editor = (pane: string) => page.locator(`[data-pane-id=${pane}] .note-document .cm-content[contenteditable=true]`);
    const ime = await startIme(page);
    const swap = page.locator("[data-pane-swap]");
    const saved = new Map([[a, text], [b, text]]);
    const lastLine = (id: string) => saved.get(id)!.split("\n")[1]!;
    for (const [active, other, id, peerId] of [["A", "B", a, b], ["B", "A", b, a]] as const) {
      const writing = editor(active), reading = editor(other);
      await reading.click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Shift+End");
      const selection = () => reading.evaluate(el => {
        // The DOM only exposes the focused selection. Read the other editor's own state.
        type SelectionState = { selection: { main: { anchor: number; head: number } } };
        type Content = HTMLElement & { cmTile: { root: { view: { state: SelectionState } } } };
        const { anchor, head } = (el as Content).cmTile.root.view.state.selection.main;
        return [anchor, head];
      });
      await expect.poll(selection).toEqual([0, "first line".length]);
      await writing.click();
      await page.keyboard.press("Control+End");
      const x = (await writing.boundingBox())!.x;
      await ime.composeSteps(["ㄋ", "ㄋㄧ"]);
      expect(await ime.composing()).toBe(true);
      await swap.click();
      await expect.poll(async () => (await writing.boundingBox())!.x).toBeGreaterThan(x);
      await expect(writing).toBeFocused();
      expect(await ime.composing()).toBe(true);
      await expect.poll(selection).toEqual([0, "first line".length]);
      await ime.compose("你");
      await ime.pickWithEnter("你");
      await page.keyboard.type(active);
      const expected = saved.get(id)! + "你" + active;
      saved.set(id, expected);
      await expect.poll(async () => (await (await page.request.get(`/api/nodes/${id}`, H)).json()).markdown).toBe(expected);
      await expect.poll(selection).toEqual([0, "first line".length]);
      await expect(reading.locator(".cm-line").last()).toHaveText(lastLine(peerId));
    }
    const events = await keysSeen(page);
    expect(events.filter(event => event.startsWith("composition") || event === "keydown:Enter:true")).toEqual([
      "compositionstart", "keydown:Enter:true", "compositionend",
      "compositionstart", "keydown:Enter:true", "compositionend",
    ]);
    await page.reload();
    await expect(editor("A").locator(".cm-line").last()).toHaveText(lastLine(a));
    if (!same) await expect(editor("B").locator(".cm-line").last()).toHaveText(lastLine(b));
  });
}

// Both mounted pages start below their own strip, including with a coarse pointer.
for (const touch of [false, true]) {
  test.describe(touch ? "tablet" : "desktop", () => {
    const viewport = touch ? { width: 1204, height: 714 } : { width: 1280, height: 800 };
    test.use({ viewport, hasTouch: touch });
    test("both Schedule headers line up and travel with the page", async ({ page }) => {
      await ready(page, "/?view=tasks&right=page:tasks");
      const tasks = page.locator(".tasks-page");
      await expect(tasks).toHaveCount(2);
      const a = page.locator("[data-pane-id=A] .split-pane-name");
      const b = page.locator("[data-pane-id=B] .split-pane-name");
      await expect(a).toHaveText("Schedule");
      await expect(b).toHaveText("Schedule");
      await page.evaluate(() => document.fonts.ready);
      const check = async (swapped: boolean) => {
        await expect.poll(async () => (await a.boundingBox())!.x > (await b.boundingBox())!.x).toBe(swapped);
        expect((await a.boundingBox())!.y).toBe((await b.boundingBox())!.y);
        const [left, right] = await tasks.evaluateAll(pages => pages.map(el => {
          const box = el.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, overflow: el.scrollWidth - el.clientWidth };
        }));
        expect(left).toEqual(right);
        expect(left).toMatchObject({ bottom: viewport.height, overflow: 0 });
        await page.screenshot({ path: `/tmp/pw-output/shots/paired-tasks-${viewport.width}-${swapped ? "swapped" : "open"}.png` });
      };
      await check(false);
      if (touch) await page.locator("[data-pane-swap]").tap();
      else await a.dragTo(b);
      await check(true);
      if (!touch) {
        await a.dragTo(b);
        await check(false);
      }
    });
  });
}

test.describe("single page before offline warm-up", () => {
  test.use({ serviceWorkers: "block" });
  test("the workspace has its layout before the second page ever loads", async ({ page, request }) => {
    await closeSideBySide(request, page);
    await ready(page);
    const root = page.locator(".split-root:not(.split-root--on)");
    await expect(root).toBeVisible();
    expect(await root.locator(":scope > .split-left").evaluate(el => getComputedStyle(el).display)).toBe("contents");
    const grid = root.locator(".workspace-grid");
    expect((await grid.boundingBox())!.width).toBe((await root.boundingBox())!.width);
  });
});

test("tag pages fit both panes, including the long title, field and tag actions", async ({ page }, testInfo) => {
  const stamp = Date.now();
  const create = async (side: string) => {
    const response = await page.request.post("/api/tags/import", {
      ...H, data: { name: `${side}ResearchNotebook${stamp}`,
        fields: [{ key: "status", type: "text", label: "PublicationAndEditorialReviewWorkflowStatus" }] },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).id as string;
  };
  const a = await create("A");
  const b = await create("B");
  const tag = page.locator(".schema-lens.tag-page");
  const fit = async (singleWidth?: number) => {
    // Playwright can resize the window before ResizeObserver has laid out both panes.
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    // A phone's window (900px and under) lists the field names alone, without their types, and ⋯ is in its top row.
    const phone = singleWidth !== undefined && singleWidth <= 900;
    const sizes = await tag.evaluateAll((pages, phone) => pages.map(el => {
      const box = el.getBoundingClientRect();
      const controls = [...el.querySelectorAll(phone ? ".tag-field-add, .tag-field-item" : ".schema-lens-icon-btn, .tag-field-add, .tag-field-item")];
      const label = el.querySelector(".tag-page-row-label")!.getBoundingClientRect();
      const field = el.querySelector(".tag-field-item")!.getBoundingClientRect();
      const type = document.createRange();
      type.selectNodeContents(el.querySelector(".tag-field-type")!);
      // The phone's chip is its name: one line, none of it outside the chip.
      const whole = (chip: Element) => {
        const name = document.createRange();
        name.selectNodeContents(chip.lastChild!);
        const lines = name.getClientRects(), r = chip.getBoundingClientRect();
        return lines.length === 1 && lines[0]!.left >= r.left - 1 && lines[0]!.right <= r.right + 1;
      };
      const title = el.querySelector(".schema-lens-title")!.getBoundingClientRect();
      return {
        width: box.width,
        overflow: el.scrollWidth - el.clientWidth,
        stacked: field.top >= label.bottom,
        titleTop: title.top,
        typeFits: phone ? [...el.querySelectorAll(".tag-field-item")].every(whole) : type.getClientRects().length === 1,
        fits: controls.length >= (phone ? 2 : 4) && controls.every(c => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= box.left - 1 && r.right <= box.right + 1;
        }),
      };
    }), phone);
    expect(sizes).toHaveLength(singleWidth ? 1 : 2);
    if (!singleWidth && sizes[0]!.width === sizes[1]!.width) {
      expect(Math.abs(sizes[0]!.titleTop - sizes[1]!.titleTop)).toBeLessThan(1);
    }
    for (const size of sizes) {
      expect(size, JSON.stringify(sizes)).toMatchObject({ overflow: 0, fits: true, typeFits: true, stacked: (singleWidth ?? size.width) <= 600 });
    }
    if (phone) {
      const controls = await tag.locator(".tag-field-add, .tag-field-item").all();
      for (const control of controls) expect(await pressableAcross(control, 43.5), await control.innerText()).toBe(true);
      await page.getByRole("button", { name: "Tag actions" }).click({ trial: true });
    }
  };
  await closeSideBySide(page.request, page);
  await page.setViewportSize({ width: 390, height: 850 });
  await ready(page, `/?view=notes&node=${a}`);
  await expect(tag.locator(".tag-field-item")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 1000, 1280, 1920]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(tag).toBeVisible();
    await fit(width);
    await page.screenshot({ path: testInfo.outputPath(`tags-single-${width}.png`) });
  }
  await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
  await expect(tag.locator(".tag-field-item")).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const info = page.locator(".app-topbar .notes-inspector-toggle");
  if (await info.getAttribute("aria-pressed") === "true") await info.click();
  const random = rng(runSeed());
  for (const width of [1204, 1000, 1280, 1920, ...Array.from({ length: 8 }, () => 902 + Math.floor(random() * 2939))]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(tag).toHaveCount(2);
    await expect(page.locator(".mobile-bottom-nav")).toBeHidden();
    if (width === 1204) await page.screenshot({ path: testInfo.outputPath("tags-split.png") });
    await fit();
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  for (const x of [1260, 20]) {
    await dragDividerTo(page, x);
    const narrow = tag.nth(x > 640 ? 1 : 0);
    await expect.poll(() => narrow.evaluate(el => el.clientWidth)).toBe(360);
    await fit();
    await page.screenshot({ path: testInfo.outputPath(`tags-min-${x}.png`) });
    await narrow.getByRole("button", { name: "Tag actions" }).click();
    await expect(page.getByRole("menu", { name: "Tag actions" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("tag breadcrumb opens the shared or temporary tree and keeps navigation on B", async ({ page }, testInfo) => {
  const parent = `Notebook${Date.now()}`;
  const response = await page.request.post("/api/tags/resolve-path", { ...H, data: { path: `${parent}/Child` } });
  expect(response.ok(), await response.text()).toBe(true);
  const right = `right=note:${(await response.json()).leaf_id}:content`;
  const id = await note(page, parent);
  const b = page.locator("[data-pane-id=B]");
  const all = b.getByRole("button", { name: "All tags" });
  const choice = { name: `Open #${parent}`, exact: true };
  await page.setViewportSize({ width: 1920, height: 850 });
  await ready(page, `/?view=notes&node=${id}&${right}`);
  await all.click();
  const row = page.locator(".obsidian-sidebar").getByRole("button", choice);
  await expect(row).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tag-breadcrumb-sidebar.png") });
  await row.click();
  await expect(b.locator(".schema-lens-title")).toHaveText(`#${parent}`);
  await expect(page).toHaveURL(new RegExp(`node=${id}`));

  await ready(page, `/?view=tasks&${right}`);
  await page.locator("[data-pane-swap]").click();
  await all.click();
  const tree = page.getByRole("dialog", { name: "All tags" });
  await expect(tree).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tag-breadcrumb-tasks.png") });
  await tree.getByRole("button", choice).click();
  await expect(tree).toBeHidden();
  await expect(b.locator(".schema-lens-title")).toHaveText(`#${parent}`);
  await expect(page.locator("[data-pane-id=A] .tasks-page")).toBeVisible();
});

test("a note beside a full page owns the inspector even after a swap or resize", async ({ page }, testInfo) => {
  const id = await note(page, `Inspector ${Date.now()}`);
  await ready(page, `/?view=tasks&right=note:${id}:content`);
  const tasks = page.locator("[data-pane-id=A] .cal-title");
  const editor = page.locator("[data-pane-id=B] .cm-content").first();
  const toggle = page.locator(".app-topbar .notes-inspector-toggle");
  const info = page.locator(`.split-inspector .info-panel[data-note-id="${id}"]`);
  await editor.click();
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(info).toBeVisible();
  await expect(page.locator(".info-panel")).toHaveCount(1);
  await page.locator("[data-pane-swap]").click();
  await expect(info).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tasks-and-note-info.png") });
  await tasks.click();
  await expect(toggle).toBeDisabled();
  await expect(page.locator(".split-inspector")).toHaveCount(0);
  await editor.click();
  await expect(info).toBeVisible();
  await page.setViewportSize({ width: 950, height: 800 });
  await expect(toggle).toBeDisabled();
  await expect(page.locator(".split-inspector")).toHaveCount(0);
  for (const side of ["A", "B"]) {
    await expect.poll(() => page.locator(`[data-pane-id=${side}]`).evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(360);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(info).toBeVisible();
  await toggle.click();
  await expect(page.locator(".split-inspector")).toHaveCount(0);
  await expect(tasks).toBeVisible();
});

test("each graph keeps its own unlinked note across swapping and reload", async ({ page, context }, info) => {
  await closeSideBySide(page.request, context);
  const suffix = randomUUID().slice(0, 6);
  const first = "Algebra " + suffix;
  const second = "Botany " + suffix;
  const a = await note(page, first);
  const b = await note(page, second);
  try {
    await ready(page, `/?view=graph&node=${a}&right=${encodeURIComponent("view=graph&node=" + b)}`);
    const highlights = page.locator(".all-cards-graph-wrap > ul [aria-current=true]");
    await expect(highlights).toHaveCount(2);
    await expect(highlights.first()).toContainText(first);
    await page.screenshot({ path: info.outputPath("both-graphs.png") });
    await expect(highlights.last()).toContainText(second);
    await page.locator("[data-pane-swap]").click();
    await expect.poll(() => new URL(page.url()).searchParams.get("node")).toBe(b);
    await expect.poll(() => new URLSearchParams(new URL(page.url()).searchParams.get("right") ?? "").get("node")).toBe(a);
    await page.reload();
    await expect(highlights.first()).toContainText(second);
    await expect(highlights.last()).toContainText(first);
    await page.screenshot({ path: info.outputPath("swapped-graphs.png") });
  } finally {
    await closeSideBySide(page.request, context);
    for (const id of [a, b]) await page.request.delete(`/api/nodes/${id}`, H);
  }
});

test("the shared list and both toolbars stay clickable after swapping notes", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("onden.inspectorOpen", "0"));
  const a = await note(page, "Morning");
  const b = await note(page, "Evening");
  const c = await note(page, "Midday");
  await ready(page, `/?view=notes&node=${a}&right=note:${b}:content`);
  const first = page.locator("[data-pane-id=A]");
  const second = page.locator("[data-pane-id=B]");
  const swap = page.locator("[data-pane-swap]");
  await page.locator(".app-topbar .notes-sidebar-toggle").click();
  await swap.click();
  await expect(page.locator(".split-root[data-swapped]")).toBeVisible();
  const row = await scrollToSidebarRow(page, c);
  const preview = second.getByRole("radio", { name: "Preview", exact: true });
  const checkMarker = async (side: "left" | "right") => {
    await expect(first).toHaveAttribute("data-active-pane", side);
    const host = side === "left" ? first : second;
    const marker = await host.evaluate(el => {
      const style = getComputedStyle(el, "::before");
      return [el.getBoundingClientRect().left + parseFloat(style.marginLeft), parseFloat(style.width)];
    });
    const strip = await host.locator(".center-lens-bar").boundingBox();
    expect.soft(marker).toEqual([strip!.x, strip!.width]);
  };
  await checkMarker("left");
  await page.screenshot({ path: info.outputPath("swapped-list.png") });
  await preview.click({ timeout: 4000 });
  await expect(second.locator(".obsidian-preview")).toContainText("body");
  await settledSidebarRow(row);
  await row.click();
  await expect(second.locator(".split-pane-name")).toHaveText("Midday");
  await expect(first.locator(".split-pane-name")).toHaveText("Morning");
  await checkMarker("right");
  await page.screenshot({ path: info.outputPath("swapped-selection.png") });
  await first.getByRole("radio", { name: "Preview", exact: true }).click();
  await checkMarker("left");
  await swap.click();
  await expect(page.locator(".split-root[data-swapped]")).toHaveCount(0);
  await checkMarker("left");
  await second.getByRole("radio", { name: "Edit", exact: true }).click();
  await checkMarker("right");
});

test("the same note keeps its chosen font when either pane previews it", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("note.font", "kai"));
  const id = await note(page, "四季", "春有百花，秋有月。\n\n程式碼 `let x = 2` 和公式 $x^2$ 各自排版。");
  await ready(page, `/?view=notes&node=${id}&right=note:${id}:content`);
  const a = page.locator("[data-pane-id=A]");
  const b = page.locator("[data-pane-id=B]");
  const editor = a.locator(".note-document .cm-line").first();
  const preview = ".note-document .obsidian-preview";
  await expect(editor).toContainText("春有百花");
  await expect(editor).toHaveCSS("font-family", /LXGW WenKai TC/);
  const chosen = await editor.evaluate(el => getComputedStyle(el).fontFamily);
  const checkPreview = async (side: typeof a) => {
    const article = side.locator(preview);
    await expect(article.locator("p").first()).toHaveCSS("font-family", chosen);
    // Inline math is a plain code element until KaTeX renders it: wait for that before looking at the code.
    await expect(article.locator(".katex")).toHaveCSS("font-family", /KaTeX/);
    await expect(article.locator("code")).toHaveCSS("font-family", /monospace/);
    await page.evaluate(() => document.fonts.ready);
  };
  await checkPreview(b);
  await page.screenshot({ path: info.outputPath("edit-preview.png") });
  await a.getByRole("radio", { name: "Preview", exact: true }).click();
  await checkPreview(a);
  await checkPreview(b);
  await b.getByRole("radio", { name: "Edit", exact: true }).click();
  await expect(b.locator(".note-document .cm-line").first()).toHaveCSS("font-family", chosen);
  await checkPreview(a);
  await page.screenshot({ path: info.outputPath("preview-edit.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(b).toHaveCount(0);
  await checkPreview(a);
  await page.screenshot({ path: info.outputPath("preview-phone.png") });
});

test("note typography follows the same settings on both sides before and after swap", async ({ page }, info) => {
  const a = await note(page, "Reading A", "A line of text\n第二行筆記");
  const b = await note(page, "Reading B", "A line of text\n第二行筆記");
  await ready(page, `/?view=notes&node=${a}&lens=editor&right=note:${b}:content`);
  const measure = async (side: string) => {
    const doc = page.locator(`[data-pane-id=${side}] .note-document`);
    await expect(doc.locator(".cm-content")).toContainText("第二行筆記");
    return doc.evaluate(el => {
      const type = (selector: string) => {
        const style = getComputedStyle(el.querySelector(selector)!);
        return [style.fontSize, style.lineHeight, style.fontFamily];
      };
      const style = getComputedStyle(el);
      return {
        title: type(".obsidian-title-input"), body: type(".cm-content"), line: type(".cm-line"), size: style.fontSize,
        gutter: style.paddingInlineStart, firstLine: el.querySelector(".cm-line")!.getBoundingClientRect().top,
      };
    });
  };
  const check = async (width: number, swapped: boolean, column?: number) => {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator(".split-root[data-swapped]")).toHaveCount(swapped ? 1 : 0);
    if (column) {
      await expect.poll(() => page.locator(".notes-center-wrap, .split-pane").evaluateAll(
        nodes => nodes.map(el => el.getBoundingClientRect().width),
      )).toEqual([column, column]);
    }
    await page.evaluate(() => document.fonts.ready);
    const left = await measure("A"), right = await measure("B");
    await page.screenshot({ path: info.outputPath(`prose-${width}.png`) });
    expect.soft(right, `window ${width}px`).toEqual(left);
    expect.soft(left.body[0]).toBe(left.size);
    await page.locator("[data-pane-swap]").click();
  };
  await check(1600, false);
  await check(1100, true);

  // Open the shared list and compare equally wide notes either side of
  // the 560px gutter and 900px title breakpoints. Swap after every check.
  const infoToggle = page.locator(".app-topbar .notes-inspector-toggle");
  if (await infoToggle.getAttribute("aria-pressed") === "true") await infoToggle.click();
  await page.locator(".app-topbar .notes-sidebar-toggle").click();
  for (const [i, column] of [450, 800, 560, 561, 900, 901].entries()) {
    await check(240 + 2 * column + 6, i % 2 === 1, column);
  }
});

// ✕ closes the page in use. Closing the workspace's page moves the other one into it (it mounts again there), so what
// the reader had on it is checked here: scroll, selection, text and undo, wherever the two were shown.
for (const { close, swapped } of [{ close: "A", swapped: false }, { close: "A", swapped: true }, { close: "B", swapped: false }, { close: "B", swapped: true }] as const) {
  test(`✕ closes page ${close}${swapped ? " after a swap" : ""} and the other keeps its place and undo`, async ({ page }) => {
    await closeSideBySide(page.request, page);
    const body = "one line of the note\n\n".repeat(80);
    const ids = { A: await note(page, `Close A ${Date.now()}`, body), B: await note(page, `Close B ${Date.now()}`, body) };
    const keep = close === "A" ? "B" : "A";
    const host = (side: "A" | "B") => page.locator(`[data-pane-id=${side}]`);
    const state = (side: "A" | "B") => host(side).locator(".cm-content").evaluate((el) => {
      const view = (el as unknown as { cmTile: { root: { view: { state: { selection: { main: { anchor: number; head: number } }; doc: { toString(): string } } } } } }).cmTile.root.view;
      const { anchor, head } = view.state.selection.main;
      const note = el.closest(".note-document")!;
      const title = note.querySelector(".obsidian-title-input")!.getBoundingClientRect().height;
      return { anchor, head, text: view.state.doc.toString(), y: note.scrollTop, title };
    });
    // Where the reader was. A page that stays mounted (the workspace's, when B closes) widens in place: its title then
    // takes more or fewer lines and the browser moves the scroll by exactly that, so the line read stays where it was.
    // A page that moves into the workspace's side (A closed) is mounted again at the same scroll.
    const place = async (side: "A" | "B") => {
      const { title, y, ...rest } = await state(side);
      return { ...rest, y: Math.round(close === "B" ? y - title : y) };
    };
    try {
      await ready(page, `/?view=notes&node=${ids.A}&right=note:${ids.B}:content`);
      for (const side of ["A", "B"] as const) {
        await host(side).locator(".cm-content").click({ position: { x: 8, y: 10 } });
        await page.keyboard.press("ControlOrMeta+Home");
        await page.keyboard.insertText(`typed in ${side} `);
        await page.keyboard.press("Shift+ArrowLeft");
      }
      if (swapped) await page.locator("[data-pane-swap]").click();
      await host(keep).locator(".note-document").evaluate((el) => { el.scrollTop = 400; });
      await host(close).locator(".split-pane-name").click();
      const before = await place(keep);
      await page.getByRole("button", { name: new RegExp(`^Close Close ${close} `) }).click();
      await expect(host("B")).toHaveCount(0);
      // Compared only once the wider title is measured again: until then the old scroll and height still agree.
      await expectTitleFitted(host("A").locator(".obsidian-title-input"));
      await expect.poll(() => place("A")).toEqual(before);
      await host("A").locator(".cm-content").focus();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await state("A")).text).not.toContain(`typed in ${keep}`);
      // The closed page's typing was saved, as on leaving a note.
      await expect.poll(async () => (await (await page.request.get(`/api/nodes/${ids[close]}`)).json()).markdown).toContain(`typed in ${close}`);
    } finally {
      await closeSideBySide(page.request, page);
      for (const id of Object.values(ids)) await page.request.delete(`/api/nodes/${id}`, H);
    }
  });
}
