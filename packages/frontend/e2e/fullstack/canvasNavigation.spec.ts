import { test, expect, type Page, type Request } from "@playwright/test";
import { ready, closeSideBySide, selectNodeByTitle, seedLayout, H, expectNoPending, expectOffline, expectOfflineReady, expectOnline, expectPending, fillWhenReady } from "./helpers";

type Item = { id: string; title: string };
type Fixture = { a: Item; b: Item; boardA: Item; boardB: Item; createTag: () => Promise<Item>; trackCanvas: (id: string) => void };

async function withBoards(page: Page, run: (fixture: Fixture) => Promise<void>) {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  const cleanup: string[] = [];
  const stamp = `Canvas-nav ${Date.now()}`;
  async function create(path: string, title: string): Promise<Item> {
    const response = await page.request.post(path, { ...H, data: {
      title, ...(path === "/api/nodes" ? { markdown: `${title} body` } : {}),
    } });
    expect(response.ok()).toBeTruthy();
    const item = await response.json() as Item;
    cleanup.push(`${path}/${item.id}`);
    return item;
  }
  try {
    const a = await create("/api/nodes", `${stamp} note A`);
    const b = await create("/api/nodes", `${stamp} note B`);
    const boardA = await create("/api/canvases", `${stamp} board A`);
    const boardB = await create("/api/canvases", `${stamp} board B`);
    for (const [board, note] of [[boardA, a], [boardB, b]]) {
      const response = await seedLayout(page.request, board.id, { ...H,
        data: { data: { nodes: [{ nodeId: note.id, x: 60, y: 60, width: 280 }] } },
      });
      expect(response.ok()).toBeTruthy();
    }
    const createTag = async () => {
      const title = `${stamp} tag`;
      const response = await page.request.post("/api/tags/resolve-path", { ...H, data: { path: title } });
      expect(response.ok()).toBeTruthy();
      const { leaf_id: id } = await response.json();
      cleanup.push(`/api/nodes/${id}`);
      return { id, title };
    };
    await run({ a, b, boardA, boardB, createTag, trackCanvas: id => cleanup.push(`/api/canvases/${id}`) });
  } finally {
    // Stop the live client before deleting only this case's isolated fixtures.
    await page.goto("about:blank");
    for (const path of cleanup.reverse()) {
      const response = await page.request.delete(path, H);
      expect(response.ok()).toBeTruthy();
    }
  }
}

// A board is a view of a note (#812 #823): it opens from the note — its own
// sidebar row, a link, the create sheet's 「Canvas」 — on its whiteboard tab.
// The old global 白板 destination with its board chooser (#734) and the
// board's tab strip (b48f1f34) are gone, so their checks went with them.
const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
// A board's name in 「有關」's paragraph (components/NoteMargin: the right panel, or the phone's 「資訊」 panel).
const boardName = (page: Page, board: Item) =>
  page.locator(".info-panel .note-margin-prose").getByRole("button", { name: board.title, exact: true });

for (const swapped of [false, true]) {
  test(`a related board opens in the second pane ${swapped ? "after swapping" : "before swapping"}`, async ({ page, context }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    try {
      await withBoards(page, async ({ a, b, boardA, boardB }) => {
        // B belongs to two boards. Only board A also has a card for the other note.
        const update = await seedLayout(page.request, boardA.id, { ...H, data: {
          data: { nodes: [{ nodeId: b.id, x: 380, y: 60, width: 280 }] },
        } });
        expect(update.ok()).toBe(true);
        await ready(page, `/?view=notes&node=${a.id}&right=note:${b.id}:content`);
        const paneA = page.locator("[data-pane-id=A]");
        const paneB = page.locator("[data-pane-id=B]");
        if (swapped) await page.locator("[data-pane-swap]").click();
        await expect.poll(async () => (await paneB.boundingBox())!.x < (await paneA.boundingBox())!.x).toBe(swapped);
        // The right panel tells about the pane in use: B's, once its text was clicked.
        await paneB.locator(".cm-content").click();
        await expect(boardName(page, boardA)).toBeVisible();
        await expect(boardName(page, boardB)).toBeVisible();
        const chosen = swapped ? boardA : boardB;
        await boardName(page, chosen).click();
        await expect(paneB.locator(".split-pane-name")).toHaveText(chosen.title);
        await expect(paneB.locator(`.react-flow__node[data-id="${b.id}"]`)).toBeVisible();
        await expect(paneB.locator(`.react-flow__node[data-id="${a.id}"]`)).toHaveCount(swapped ? 1 : 0);
        await expect(paneA.locator(".cm-content")).toContainText(`${a.title} body`);
        await page.screenshot({ path: info.outputPath("related-board.png") });
      });
    } finally {
      await closeSideBySide(page.request, context);
    }
  });
}

for (const phone of [false, true]) {
  test(`a board opened from a note's relations is a page: Back returns to the note (${phone ? "phone" : "desktop"})`, async ({ page }) => {
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await withBoards(page, async ({ a, boardB }) => {
      const update = await seedLayout(page.request, boardB.id, { ...H, data: { data: { nodes: [{ nodeId: a.id, x: 60, y: 60, width: 280 }] } } });
      expect(update.ok()).toBe(true);
      await ready(page, `/?view=notes&node=${a.id}`);
      const text = page.locator(".note-document .cm-content");
      await expect(text).toContainText(`${a.title} body`);
      for (let round = 0; round < 2; round++) { // twice: the way back leaves the note as it was, to go from again
        // A phone shows 「有關」 in the panel its header's 「資訊」 opens; a wide window in the right panel.
        if (phone) await page.getByRole("button", { name: "Info", exact: true }).filter({ visible: true }).click();
        await boardName(page, boardB).click();
        await expect(card(page, a.id)).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`node=${boardB.id}.*lens=canvas`));
        await page.goBack();
        await expect(text).toContainText(`${a.title} body`);
        await expect(page.locator(".kw-canvas-wrap")).toHaveCount(0);
        await expect(page).toHaveURL(new RegExp(`node=${a.id}`));
      }
      await page.goForward();
      await expect(card(page, a.id)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`node=${boardB.id}.*lens=canvas`));
    });
  });
}

test("a board opened from the phone's info sheet shows, and Back returns to the note", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await withBoards(page, async ({ a, boardA }) => {
    await ready(page, `/?view=notes&node=${a.id}`);
    await expect(page.locator(".note-document .cm-content")).toContainText(`${a.title} body`);
    await page.getByRole("button", { name: "Info", exact: true }).filter({ visible: true }).click();
    const sheet = page.locator(".note-info-sheet");
    await sheet.getByRole("button", { name: boardA.title }).click();
    await expect(card(page, a.id)).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`node=${boardA.id}.*lens=canvas`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`node=${a.id}`));
    await expect(page.locator(".kw-canvas-wrap")).toHaveCount(0);
    await expect(page.locator(".note-document .cm-content")).toContainText(`${a.title} body`);
    await expect(sheet).toHaveCount(0);
  });
});

test("note navigation and card selection keep their distinct views", async ({ page }) => {
  test.setTimeout(90_000);
  await withBoards(page, async ({ a, b, boardA, boardB }) => {
    // Both boards contain A: selecting its card must keep the board the user
    // chose, even when A remembers a prior editor view or another membership.
    const update = await seedLayout(page.request, boardB.id, { ...H, data: {
      data: { nodes: [
        { nodeId: b.id, x: 60, y: 60, width: 280 },
        { nodeId: a.id, x: 400, y: 60, width: 280 },
      ] },
    } });
    expect(update.ok()).toBeTruthy();

    // A board's note opens on its board, and a reload keeps it there.
    await ready(page, `/?view=notes&node=${boardA.id}`);
    await expect(card(page, a.id)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`node=${boardA.id}.*lens=canvas`));
    await page.reload();
    await expect(card(page, a.id)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`node=${boardA.id}.*lens=canvas`));

    // A plain note opens on its text: no board.
    await selectNodeByTitle(page, a.title);
    await expect(page.locator(".note-document .cm-content")).toContainText(`${a.title} body`);
    await expect(page.locator(".kw-canvas-wrap")).toHaveCount(0);

    // The other board, from its sidebar row: both of its cards.
    await selectNodeByTitle(page, boardB.title);
    await expect(card(page, b.id)).toBeVisible();
    await expect(card(page, a.id)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`node=${boardB.id}.*lens=canvas`));

    // A card selected on it keeps that board (not A's other board, not A's
    // remembered editor view). A card is not a page: picking it selects it and
    // the address keeps naming the board (#2207, changes/2026-11-30-board-card-url.md),
    // so a reload comes back to this board.
    await card(page, a.id).click();
    await expect(card(page, a.id)).toHaveClass(/\bselected\b/);
    await expect(page).toHaveURL(new RegExp(`node=${boardB.id}.*lens=canvas`));
    await expect(card(page, b.id)).toBeVisible();
    await page.reload();
    await expect(card(page, a.id)).toBeVisible();
    await expect(card(page, b.id)).toBeVisible();

    // Explicit navigation to A shows its text again.
    await selectNodeByTitle(page, a.title);
    await expect(page.locator(".note-document .cm-content")).toContainText(`${a.title} body`);
    await expect(page.locator(".kw-canvas-wrap")).toHaveCount(0);
  });
});

test("a board made offline opens on its whiteboard and reopens before the server has its note", async ({ page, context }) => {
  test.setTimeout(90_000);
  await withBoards(page, async ({ a, trackCanvas }) => {
    await ready(page, `/?view=notes&node=${a.id}&lens=editor`);
    await expect(page.locator(".note-document .cm-content")).toContainText(`${a.title} body`);
    await expectOnline(page);
    await expectOfflineReady(page); // the board's code is on hand offline, as on a used device
    try {
      await context.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await expectOffline(page);

      // The notes list's ＋ › Canvas › Create: queued like any note (createKinds).
      await page.locator(".obsidian-sidebar").getByRole("button", { name: "Create", exact: true }).click();
      const sheet = page.locator(".create-sheet-popover, .create-sheet-layer").filter({ visible: true });
      await sheet.getByRole("radio", { name: "Canvas" }).click();
      await sheet.getByRole("button", { name: "Create", exact: true }).click();
      await expect(page).toHaveURL(/lens=canvas/);
      const boardId = new URL(page.url()).searchParams.get("node")!;
      expect(boardId).toBeTruthy();
      trackCanvas(boardId);
      await expect(page.locator(".kw-canvas-wrap")).toBeVisible();
      await expectPending(page);

      // Name it on its 內容 tab (still offline), then back to its board.
      const offlineTitle = `Offline board ${Date.now()}`;
      await page.getByRole("tab", { name: "Content", exact: true }).click();
      await fillWhenReady(page.locator(".obsidian-title-input"), offlineTitle);
      await page.getByRole("tab", { name: "Canvas", exact: true }).click();
      await expect(page.locator(".kw-canvas-wrap")).toBeVisible();

      // Away and back while still offline (the sidebar search answers from
      // this device): it reopens on its board.
      await selectNodeByTitle(page, a.title);
      await expect(page.locator(".kw-canvas-wrap")).toHaveCount(0);
      await selectNodeByTitle(page, offlineTitle);
      await expect(page).toHaveURL(new RegExp(`node=${boardId}.*lens=canvas`));
      await expect(page.locator(".kw-canvas-wrap")).toBeVisible();
      await expect(page.locator(".note-document .cm-content")).toHaveCount(0);
    } finally {
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    }
    await expectNoPending(page, { timeout: 15_000 });
    const boardId = new URL(page.url()).searchParams.get("node")!;
    await expect.poll(async () => {
      const res = await page.request.get(`/api/canvases/${boardId}`);
      return res.ok() ? (await res.json()).title : null;
    }).toMatch(/^Offline board /);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`node=${boardId}.*lens=canvas`));
    await expect(page.locator(".kw-canvas-wrap")).toBeVisible();
  });
});

for (const outcome of ["delayed", "denied"] as const) {
  test(`switching boards with a ${outcome} read cannot display or edit the previous board`, async ({ page }) => {
    await withBoards(page, async ({ a, b, boardA, boardB }) => {
      await ready(page, `/?view=notes&node=${boardA.id}&lens=editor`);
      const previousCard = page.locator(`.react-flow__node[data-id="${a.id}"]`);
      await expect(previousCard).toBeVisible();
      const previousBox = await previousCard.boundingBox();
      expect(previousBox).not.toBeNull();
      const before = await (await page.request.get(`/api/canvases/${boardA.id}`)).json();

      const writes: string[] = [];
      const observeWrite = (request: Request) => {
        if (["PATCH", "DELETE"].includes(request.method())
          && [`/api/canvases/${boardA.id}`, `/api/boards/${boardA.id}`].includes(new URL(request.url()).pathname)) writes.push(request.method());
      };
      page.on("request", observeWrite);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let requested = false;
      const url = `**/api/canvases/${boardB.id}`;
      await page.route(url, async route => {
        if (route.request().method() !== "GET") { await route.continue(); return; }
        requested = true;
        if (outcome === "denied") {
          await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "forbidden" }) });
        } else {
          const response = await route.fetch();
          await held;
          await route.fulfill({ response });
        }
      });
      try {
        await selectNodeByTitle(page, boardB.title);
        await expect.poll(() => requested).toBe(true);
        await expect(page).toHaveURL(new RegExp(`node=${boardB.id}`));
        await expect(previousCard).toHaveCount(0);
        await expect(page.locator(`.react-flow__node[data-id="${b.id}"]`)).toHaveCount(0);

        // A gesture at the old card's position must not reach its former writer.
        const x = previousBox!.x + Math.min(30, previousBox!.width / 2);
        const y = previousBox!.y + Math.min(30, previousBox!.height / 2);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 80, y + 40, { steps: 3 });
        await page.mouse.up();
        expect(writes).toEqual([]);
        const after = await (await page.request.get(`/api/canvases/${boardA.id}`)).json();
        expect(after.data).toEqual(before.data);

        if (outcome === "delayed") {
          release();
          await expect(page.locator(`.react-flow__node[data-id="${b.id}"]`)).toBeVisible();
          await expect(previousCard).toHaveCount(0);
        }
      } finally {
        release();
        await page.unroute(url);
        page.off("request", observeWrite);
      }
    });
  });
}
for (const destination of ["across", "in place", "after narrowing"] as const) {
  const beside = destination === "across";
  test(`a new card link on the second board opens ${destination}`, async ({ page, context }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    try {
      await withBoards(page, async ({ a, b, boardB }) => {
        const title = `Sketch ${Date.now()}`;
        const updated = await page.request.patch(`/api/nodes/${b.id}`, { ...H, data: { markdown: `See [[${title}]]` } });
        expect(updated.ok()).toBe(true);
        await ready(page, `/?view=notes&node=${a.id}&right=note:${boardB.id}:canvas`);
        const paneA = page.locator("[data-pane-id=A]");
        const paneB = page.locator("[data-pane-id=B]");
        const link = paneB.locator(".card-md-preview .wikilink-token", { hasText: title });
        await expect(link).toBeVisible();
        if (beside) await page.locator("[data-pane-swap]").click();
        if (destination === "after narrowing") {
          await page.route("**/api/nodes", async route => {
            if (route.request().method() === "POST") {
              await page.setViewportSize({ width: 390, height: 844 });
              await expect(paneB).toHaveCount(0);
            }
            await route.continue();
          });
          const creation = page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/nodes");
          await link.click();
          const created = (await creation).postDataJSON();
          expect(created.title).toBe(title);
          await expect(page).toHaveURL(url => url.searchParams.get("node") === created.id);
          await expect(page.locator(".cm-content")).toHaveText("");
          await page.screenshot({ path: info.outputPath("created-after-narrowing.png") });
          return;
        }
        await link.click({ modifiers: beside ? ["ControlOrMeta"] : [] });
        await expect((beside ? paneA : paneB).locator(".split-pane-name")).toHaveText(title);
        if (beside) await expect(link).toBeVisible();
        else await expect(paneA.locator(".cm-content")).toContainText(a.title);
        await page.screenshot({ path: info.outputPath("created-from-card.png") });
      });
    } finally {
      await closeSideBySide(page.request, context);
    }
  });
}
