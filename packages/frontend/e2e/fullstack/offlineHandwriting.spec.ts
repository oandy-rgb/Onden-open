// Journey [offline-handwriting] — THE proof for the offline-ink fix.
//
// Before the fix, ink/annotation saves went through a raw `void fetch(...)`
// that bypassed the offline queue, so a stroke drawn offline was lost: not
// queued, not recovered on reconnect. These two compound workflows model a
// person sketching on a phone with no signal:
//
//   1. offline → create a handwriting note → DRAW strokes → TYPE a title →
//      a pending count surfaces (the strokes ARE queued) → reconnect →
//      the server has BOTH the ink_data (with strokes) and the title.
//      (proves Task A: ink saves ride the offline queue.)
//
//   2. offline → draw → RELOAD WHILE STILL OFFLINE → the strokes are still
//      visible (cold-start from the local mirror, not a network GET) →
//      reconnect → the server converges. (proves Task B: ink_data mirror +
//      offline-boot read path.)
//
// Offline is simulated exactly like syncStatus.spec.ts / offline-capture-sync:
// context.setOffline() cuts transport, and we dispatch the window
// "offline"/"online" events the app's connection state flips on. Server reads
// use page.request (honours setOffline) and only run after reconnect.
import { test, expect, type Page } from "@playwright/test";
import { onePagePdf } from "./onePagePdf";
import { H, PAGE, clearRecoveryCopies, closeSideBySide, pendingCount, ready, expectNoPending, expectOffline, expectOfflineReady, expectOnline, expectPending } from "./helpers";

type Attr = { key: string; value: string };
type InkDoc = {
  morePages?: { pages: Record<string, { doc: InkDoc }>; order?: string[] };
  version: number;
  strokes: Array<{ id: string; points: number[][] }>;
  erased: Record<string, Array<[number, number]>>;
  page: { width: number };
};

async function fetchInkDoc(page: Page, nodeId: string, key = "ink_data"): Promise<InkDoc | null> {
  const res = await page.request.get(`/api/nodes/${nodeId}/attributes`);
  if (!res.ok()) return null;
  const attrs = (await res.json()) as Attr[];
  const raw = attrs.find((a) => a.key === key)?.value;
  if (!raw) return null;
  try { return JSON.parse(raw) as InkDoc; } catch { return null; }
}

async function fetchTitle(page: Page, nodeId: string): Promise<string | null> {
  const res = await page.request.get("/api/bootstrap");
  if (!res.ok()) return null;
  const b = await res.json();
  return b.nodes.find((n: { id: string }) => n.id === nodeId)?.title ?? null;
}

/** Drag a polyline with the mouse (pointerType "mouse" → simulated pressure). */
async function drawStroke(page: Page, points: Array<[number, number]>) {
  await page.mouse.move(points[0][0], points[0][1]);
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) {
    await page.mouse.move(x, y, { steps: 8 });
  }
  await page.mouse.up();
}

async function goOffline(page: Page, context: import("@playwright/test").BrowserContext) {
  await expectOfflineReady(page);
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expectOffline(page);
}

async function goOnline(page: Page, context: import("@playwright/test").BrowserContext) {
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expectOnline(page);
}

// ── 1 — Draw + title OFFLINE, both survive the reconnect drain ──────────────
test("offline handwriting: strokes + title queue and converge on reconnect", { tag: "@critical" }, async ({ page, context }) => {
  const stamp = Date.now();
  await ready(page, "/?view=notes");
  await expectOnline(page);
  await expectNoPending(page); // clean queue

  // Create the handwriting note WHILE ONLINE (node-create is a separate
  // concern, already covered by inkNote.spec). We then go offline and exercise
  // the thing under test: the ink save + a title edit while offline.
  await page.locator(".palette-trigger").click();
  await page.locator(".palette-input-wrap input").fill(">handwritten");
  const action = page.locator(".palette-item", { hasText: "New handwritten note" });
  await expect(action).toBeVisible();
  await action.click();
  await expect(page.locator(".ink-note")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => new URL(page.url()).searchParams.get("node")).not.toBeNull();
  const nodeId = new URL(page.url()).searchParams.get("node")!;

  // ── Go offline, THEN draw + rename ────────────────────────────────────────
  await goOffline(page, context);

  const pageBox = await page.locator(".pagebook-page").boundingBox();
  expect(pageBox).not.toBeNull();
  const { x, y } = pageBox!;
  await drawStroke(page, [[x + 100, y + 80], [x + 220, y + 110], [x + 340, y + 90]]);
  await drawStroke(page, [[x + 120, y + 180], [x + 260, y + 200], [x + 380, y + 170]]);

  const title = `Offline sketch ${stamp}`;
  await page.locator(".obsidian-title-input").fill(title);
  // Click away from the title so the title autosave (debounced PATCH) commits.
  await page.locator(".ink-note").click({ position: { x: 10, y: 10 } });

  // Both the ink save (debounced ~800ms) and the title PATCH are QUEUED, not
  // sent — the sync chip surfaces a pending count > 0.
  await expectPending(page, { timeout: 10_000 });
  await page.screenshot({ path: "/tmp/pw-output/shots/offline-handwriting-queued.png" });

  // The network GET is dead while offline, so the server has nothing yet —
  // this is the bug-proving moment: pre-fix, the stroke lived only in volatile
  // engine state and would die here.
  await expect.poll(async () => (await fetchInkDoc(page, nodeId))?.strokes.length ?? 0, { timeout: 3_000 })
    .toBe(0);

  // ── Reconnect → the queued ink + title drain to the backend ──────────────
  await goOnline(page, context);
  await expectNoPending(page, { timeout: 15_000 });

  // Server truth: BOTH strokes persisted under ink_data…
  await expect.poll(async () => (await fetchInkDoc(page, nodeId))?.strokes.length ?? 0, { timeout: 15_000 })
    .toBe(2);
  const doc = (await fetchInkDoc(page, nodeId))!;
  expect(doc.version).toBe(1);
  expect(doc.strokes[0].points.length).toBeGreaterThan(1);
  // …and the title edit made offline also landed.
  await expect.poll(() => fetchTitle(page, nodeId), { timeout: 15_000 }).toBe(title);
});

// ── 2 — Draw OFFLINE, REMOUNT the ink host STILL OFFLINE → strokes survive ──
// Proves Task B: the ink host's primary read is a network GET of /attributes;
// offline that GET fails, so the host must fall back to the local ink_data
// MIRROR. We trigger a true cold remount of the ink view WITHOUT a full page
// reload — a full reload offline hits the SSR/auth shell (the app can't boot
// the SPA offline through the playwright SW), whereas an in-app node switch is
// exactly the remount a user causes by tapping another note and back. The
// switch is client-side (history pushState + popstate, the app's own router),
// so it stays on the live, authenticated SPA while offline.
test("offline handwriting: a stroke drawn offline survives an offline host remount (mirror cold-start)", async ({ page, context }) => {
  const stamp = Date.now();
  // A second note to bounce to (created online, so it has a real id) — the
  // vehicle for forcing the ink host to UNMOUNT and re-mount. Made before the
  // app boots so its first load has it: one made after reaches the app only by
  // a live update, which can lose the race with going offline.
  const other = await (await page.request.post("/api/nodes", {
    ...H,
    data: { title: `Decoy ${stamp}`, markdown: "# decoy\n\nx" },
  })).json();
  await ready(page, "/?view=notes");
  await expectNoPending(page);

  await page.locator(".palette-trigger").click();
  await page.locator(".palette-input-wrap input").fill(">handwritten");
  const action = page.locator(".palette-item", { hasText: "New handwritten note" });
  await expect(action).toBeVisible();
  await action.click();
  await expect(page.locator(".ink-note")).toBeVisible({ timeout: 15_000 });
  const nodeId = new URL(page.url()).searchParams.get("node")!;
  await page.locator(".obsidian-title-input").fill(`Offline cold-start ${stamp}`);

  // ── Go offline, draw, let the debounced save settle into the mirror+queue ─
  await goOffline(page, context);
  const box = (await page.locator(".pagebook-page").boundingBox())!;
  await drawStroke(page, [[box.x + 90, box.y + 90], [box.x + 250, box.y + 130], [box.x + 360, box.y + 100]]);
  await expectPending(page, { timeout: 10_000 });

  // ── Client-side switch AWAY (still offline) → ink host unmounts ───────────
  const navTo = async (id: string) => {
    await page.evaluate((nodeId) => {
      const url = new URL(window.location.href);
      url.searchParams.set("node", nodeId);
      window.history.pushState(null, "", url.toString());
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, id);
  };
  await navTo(other.id);
  await expect(page.locator(".ink-note")).toHaveCount(0, { timeout: 10_000 });
  await page.locator(".cm-content").waitFor({ state: "visible", timeout: 10_000 });

  // ── …and BACK to the ink note (still offline) → ink host COLD-mounts ─────
  // Its /attributes GET fails offline; the cold-start fallback must read the
  // stroke from the local mirror so the engine re-hydrates the drawing.
  await navTo(nodeId);
  await expect(page.locator(".ink-note")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: "/tmp/pw-output/shots/offline-handwriting-coldstart.png" });

  // Behavioural proof of the cold-start mirror read: draw a SECOND stroke,
  // still offline. The engine re-serialises its FULL document — if the cold
  // mount had NOT loaded the first stroke from the mirror, the engine booted
  // empty and this save would carry only 1 stroke. After reconnect the server
  // must hold BOTH strokes (the loaded one + the new one).
  const box2 = (await page.locator(".pagebook-page").boundingBox())!;
  await drawStroke(page, [[box2.x + 110, box2.y + 220], [box2.x + 260, box2.y + 250], [box2.x + 380, box2.y + 230]]);

  // ── Reconnect → the queued strokes drain; server converges on TWO ────────
  await goOnline(page, context);
  await expectNoPending(page, { timeout: 15_000 });
  await expect.poll(async () => (await fetchInkDoc(page, nodeId))?.strokes.length ?? 0, { timeout: 15_000 })
    .toBe(2);
});

async function splitNotebook(page: Page, title = "Split notebook") {
  await page.setViewportSize({ width: 1600, height: 900 });
  const created = await page.request.post("/api/nodes", { ...H, data: { title, markdown: "Start" } });
  expect(created.ok(), `${created.status()} ${await created.text()}`).toBe(true);
  const { id } = await created.json();
  const path = `/api/nodes/${id}`;
  const view = await page.request.post(`${path}/views`, { ...H, data: { name: "Handwriting", layout: "handwriting" } });
  expect(view.ok()).toBe(true);
  const { views } = await (await page.request.get(`${path}/views`)).json();
  const tab = views.find((row: { layout: string }) => row.layout === "handwriting").id;
  return { id, path, tab };
}

test("split handwriting: offline text and strokes on one note both drain on reconnect", async ({ page, context }) => {
  const { id, path, tab } = await splitNotebook(page);
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&right=note:${id}:${tab}`);
    const editor = page.locator("[data-pane-id=A] .cm-content[contenteditable=true]").first();
    const paper = page.locator("[data-pane-id=B] .handwriting-pane .page-ink-surface").first();
    await expect(editor).toBeVisible();
    await expect(paper).toBeVisible();
    await expectNoPending(page);
    await goOffline(page, context);
    await editor.click();
    await page.keyboard.insertText("Typed offline");
    const box = (await paper.boundingBox())!;
    const x = box.x + box.width / 3, y = box.y + 100;
    await drawStroke(page, [[x, y], [x + 80, y + 30], [x + 125, y]]);
    await expect.poll(() => pendingCount(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await expect(editor).toContainText("Typed offline");
    await goOnline(page, context);
    await expectNoPending(page, { timeout: 15_000 });
    await expect.poll(async () => (await fetchInkDoc(page, id, "note_ink"))?.strokes.length).toBe(1);
    await expect.poll(async () => (await (await page.request.get(path)).json()).markdown).toContain("Typed offline");
    expect(await fetchInkDoc(page, id)).toBeNull();
    await page.reload();
    await expect(editor).toContainText("Typed offline");
    await expect(paper).toBeVisible();
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

function notebookCanvases(page: Page, key?: string) {
  const sheet = key ? `[data-page-key="${key}"] ` : "";
  const surface = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane ${sheet}.page-ink-surface`).first();
  const draw = async (side: string, band: number) => {
    const box = (await surface(side).boundingBox())!;
    const x = box.x + box.width / 3, y = box.y + box.height * band;
    await drawStroke(page, [[x, y], [x + 80, y + 10], [x + 125, y]]);
  };
  // Read the committed canvas only. A wet stroke or an entry in the queue is not evidence that the other page painted it.
  const painted = (side: string, band: number) => surface(side).locator("canvas").first().evaluate((el, band) => {
    const canvas = el as HTMLCanvasElement;
    const pixels = canvas.getContext("2d")!.getImageData(0, Math.floor(canvas.height * (band - 0.03)), canvas.width, Math.ceil(canvas.height * 0.08)).data;
    return pixels.some((value, i) => i % 4 === 3 && value > 0);
  }, band);
  return { surface, draw, painted };
}

test("split handwriting: phone width hides the offline paper and widening restores it without reload", async ({ page, context }, testInfo) => {
  const a = await splitNotebook(page, "Reading");
  const b = await splitNotebook(page, "Writing");
  const right = `note:${b.id}:${b.tab}`;
  const { surface, draw, painted } = notebookCanvases(page);
  const checkSplit = async () => {
    await expect(page).toHaveURL(url => url.searchParams.get("node") === a.id && url.searchParams.get("right") === right);
    await expect(page.locator("[data-pane-id=A] .cm-content").first()).toContainText("Start");
    await expect(page.locator("[data-pane-id=B] .split-pane-name")).toHaveText("Writing");
    await expect(page.locator("[data-pane-id=B] .view-tabs [role=tab][aria-selected=true]")).toHaveAttribute("data-tab-key", b.tab);
    await expect(surface("B")).toBeVisible();
  };
  try {
    await ready(page, `/?view=notes&node=${a.id}&lens=editor&right=${right}`);
    const origin = await page.evaluate(() => performance.timeOrigin);
    await checkSplit();
    await expectNoPending(page);
    await goOffline(page, context);
    await draw("B", 0.2);
    await expect.poll(() => painted("B", 0.2)).toBe(true);
    await expectPending(page);

    for (const width of [900, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator(".split-pane, .split-divider, [data-pane-swap]")).toHaveCount(0);
      await expect(page).toHaveURL(url => url.searchParams.get("node") === a.id && !url.searchParams.has("right"));
      await expect(page.locator(".cm-content").first()).toContainText("Start");
    }
    await page.screenshot({ path: testInfo.outputPath("reading-phone.png") });
    for (const width of [901, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await checkSplit();
      await expect.poll(() => painted("B", 0.2)).toBe(true);
    }
    await draw("B", 0.4);
    await expect.poll(() => painted("B", 0.4)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("writing-restored.png") });
    await goOnline(page, context);
    await expectNoPending(page, { timeout: 15_000 });
    // The second stroke may still be in the editor debounce when the first queued write drains.
    await expect.poll(async () => (await fetchInkDoc(page, b.id, "note_ink"))?.strokes.length, { timeout: 15_000 }).toBe(2);
    const strokes = (await fetchInkDoc(page, b.id, "note_ink"))?.strokes;
    expect(strokes).toHaveLength(2);
    expect(strokes![0]!.id).not.toBe(strokes![1]!.id);
    expect(await fetchInkDoc(page, a.id, "note_ink")).toBeNull();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("different notebooks keep their own offline strokes after a swap, reconnect and reload", async ({ page, context }, testInfo) => {
  const a = await splitNotebook(page, "Upper stroke");
  const b = await splitNotebook(page, "Lower stroke");
  const { surface, draw, painted } = notebookCanvases(page);
  const checkPaper = async (side: string, title: string, own: number, other: number) => {
    await expect(page.locator(`[data-pane-id=${side}] .split-pane-name`)).toHaveText(title);
    await expect.poll(() => painted(side, own)).toBe(true);
    expect(await painted(side, other)).toBe(false);
  };
  const savedStroke = async (id: string) => {
    const doc = await fetchInkDoc(page, id, "note_ink");
    expect(doc?.strokes).toHaveLength(1);
    expect(await fetchInkDoc(page, id)).toBeNull();
    return doc!.strokes[0]!;
  };
  try {
    await ready(page, `/?view=notes&node=${a.id}&lens=editor&tab=${a.tab}&right=note:${b.id}:${b.tab}`);
    for (const side of ["A", "B"]) await expect(surface(side)).toBeVisible();
    await expectNoPending(page);
    await goOffline(page, context);
    await draw("A", 0.2);
    await checkPaper("A", "Upper stroke", 0.2, 0.4);
    expect(await painted("B", 0.2)).toBe(false);
    await draw("B", 0.4);
    await expect.poll(() => pendingCount(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await page.locator("[data-pane-swap]").click();
    await expect.poll(async () => (await surface("A").boundingBox())!.x > (await surface("B").boundingBox())!.x).toBe(true);
    await checkPaper("A", "Upper stroke", 0.2, 0.4);
    await checkPaper("B", "Lower stroke", 0.4, 0.2);
    await page.screenshot({ path: testInfo.outputPath("two-notebooks-offline.png") });

    await goOnline(page, context);
    await expectNoPending(page, { timeout: 15_000 });
    const upper = await savedStroke(a.id);
    const lower = await savedStroke(b.id);
    expect(upper.id).not.toBe(lower.id);
    expect(upper.points[0]![1]).toBeLessThan(lower.points[0]![1]!);
    // The URL records visual order. After reload the left paper mounts in A.
    await page.reload();
    for (const side of ["A", "B"]) await expect(surface(side)).toBeVisible();
    await checkPaper("A", "Lower stroke", 0.4, 0.2);
    await checkPaper("B", "Upper stroke", 0.2, 0.4);
    await expectNoPending(page);
    expect(await savedStroke(a.id)).toEqual(upper);
    expect(await savedStroke(b.id)).toEqual(lower);
    await page.screenshot({ path: testInfo.outputPath("two-notebooks-reloaded.png") });
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("same paper: both sides show each offline stroke and reconnect without duplicates", async ({ page, context }) => {
  const { id, tab } = await splitNotebook(page);
  const { surface, draw, painted } = notebookCanvases(page);
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    for (const side of ["A", "B"]) {
      await expect(surface(side)).toBeVisible();
      expect(await painted(side, 0.2)).toBe(false);
    }
    await expectNoPending(page);
    await goOffline(page, context);
    await draw("A", 0.2);
    await expect.poll(() => painted("A", 0.2)).toBe(true);
    await expect.poll(() => painted("B", 0.2)).toBe(true);
    await page.locator("[data-pane-id=B] .ink-note").press("Control+z");
    for (const side of ["A", "B"]) await expect.poll(() => painted(side, 0.2)).toBe(false);
    await page.locator("[data-pane-id=A] .ink-note").press("Control+Shift+z");
    for (const side of ["A", "B"]) await expect.poll(() => painted(side, 0.2)).toBe(true);
    await draw("B", 0.4);
    await expect.poll(() => painted("B", 0.4)).toBe(true);
    await expect.poll(() => painted("A", 0.4)).toBe(true);
    await expectPending(page);
    await page.locator("[data-pane-swap]").click();
    for (const side of ["A", "B"]) {
      for (const band of [0.2, 0.4]) await expect.poll(() => painted(side, band)).toBe(true);
    }
    await expect(page.locator(`.split-inspector .info-panel[data-note-id="${id}"] .info-panel-tab`).first()).toBeVisible();
    if (process.env.ONDEN_SHOT) await page.screenshot({ path: process.env.ONDEN_SHOT });
    await goOnline(page, context);
    await expectNoPending(page, { timeout: 15_000 });
    await expect.poll(async () => (await fetchInkDoc(page, id, "note_ink"))?.strokes.length).toBe(2);
    expect(new Set((await fetchInkDoc(page, id, "note_ink"))!.strokes.map(s => s.id)).size).toBe(2);
    expect(await fetchInkDoc(page, id)).toBeNull();
    await page.reload();
    for (const side of ["A", "B"]) {
      await expect(surface(side)).toBeVisible();
      for (const band of [0.2, 0.4]) await expect.poll(() => painted(side, band)).toBe(true);
    }
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("a refused stroke on reconnect survives the other pane's next save beside another client's ink", async ({ page, context, browser }, info) => {
  const { id, tab, path } = await splitNotebook(page);
  const { storageState, baseURL } = info.project.use;
  const other = await browser.newContext({ storageState, baseURL, viewport: { width: 1600, height: 900 } });
  const url = `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`;
  const local = notebookCanvases(page);
  const remote = await other.newPage();
  const peer = notebookCanvases(remote);
  try {
    await ready(page, url);
    await ready(remote, url);
    for (const view of [local, peer]) {
      for (const side of ["A", "B"]) await expect(view.surface(side)).toBeVisible();
    }
    await expectNoPending(page);
    await goOffline(page, context);
    await local.draw("A", 0.2);
    await expectPending(page);
    await peer.draw("B", 0.6);
    await expect.poll(async () => (await fetchInkDoc(remote, id, "note_ink"))?.strokes.length).toBe(1);
    const remoteId = (await fetchInkDoc(remote, id, "note_ink"))!.strokes[0]!.id;
    // Inject just the first replay response. The local queue, recovery, next
    // save, server merge and reload all run as in the app.
    let rejected = 0;
    await page.route(`**${path}/attributes/note_ink`, route => {
      if (route.request().method() !== "PUT" || rejected) return route.continue();
      rejected++;
      return route.fulfill({ status: 403, json: { error: "forbidden" } });
    });
    await goOnline(page, context);
    // First that the replay met the injected refusal, then what the app did with it: a red on the second line is
    // a refused stroke with no recovery copy, a red on the first only says the refusal never happened.
    await expect.poll(() => rejected, "the replay reached the injected refusal").toBe(1);
    await expect(page.locator(".failed-write-recovery .fwr-card")).toHaveCount(1);
    for (const side of ["A", "B"]) expect(await local.painted(side, 0.2)).toBe(true);
    expect(await clearRecoveryCopies(page)).toBe(1);
    await local.draw("B", 0.4);
    await expect.poll(async () => (await fetchInkDoc(page, id, "note_ink"))?.strokes.length).toBe(3);
    const strokes = (await fetchInkDoc(page, id, "note_ink"))!.strokes;
    expect(new Set(strokes.map(s => s.id)).size).toBe(3);
    expect(strokes.map(s => s.id)).toContain(remoteId);
    await expectNoPending(page);
    for (const client of [page, remote]) {
      await client.reload();
      const view = notebookCanvases(client);
      for (const side of ["A", "B"]) {
        await expect(view.surface(side)).toBeVisible();
        for (const band of [0.2, 0.4, 0.6]) await expect.poll(() => view.painted(side, band)).toBe(true);
      }
    }
  } finally {
    await other.close();
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("same paper: an image and both offline text boxes survive swapping and reconnect", async ({ page, context }) => {
  const { id, tab } = await splitNotebook(page);
  const pane = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane`);
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    for (const side of ["A", "B"]) await expect(pane(side).locator(".page-ink-surface")).toBeVisible();
    await pane("B").evaluate(async target => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 80;
      canvas.getContext("2d")!.fillRect(0, 0, 80, 80);
      const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([png], "square.png", { type: "image/png" }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    });
    for (const side of ["B", "A"]) await expect(pane(side).locator("[data-page-image] img")).toBeVisible();
    const imageX = async () => {
      const attrs = await (await page.request.get(`/api/nodes/${id}/attributes`)).json() as Attr[];
      const value = attrs.find(attr => attr.key === "page_images")?.value;
      return value ? JSON.parse(value).pages.page.images[0].x as number : null;
    };
    await expect.poll(imageX).not.toBeNull();
    const initialX = await imageX();
    await expectNoPending(page);
    await goOffline(page, context);
    const left = (side: string) => pane(side).locator("[data-page-image]").evaluate(el => el.getBoundingClientRect().left);
    // Inserting selects the picture on B. Deselect it before moving from A.
    await pane("B").locator("[data-page-image-box]").press("Escape");
    await expect(pane("B").locator("[data-page-image-handle]")).toHaveCount(0);
    const before = await left("B");
    await pane("A").locator('[data-ink-tool="hand"]').click();
    await pane("A").locator("[data-page-image-box]").press("Shift+ArrowRight");
    await expect.poll(() => left("B")).toBeGreaterThan(before);
    await expect(pane("A").locator("[data-page-image-handle]")).toHaveCount(4);
    await expect(pane("B").locator("[data-page-image-handle]")).toHaveCount(0);
    for (const [side, other, y] of [["A", "B", 85], ["B", "A", 180]] as const) {
      const here = pane(side);
      await here.locator('[data-ink-tool="text"]').click();
      await here.locator(".page-ink-surface").click({ position: { x: 80, y } });
      const input = here.locator(".page-text-input");
      await input.fill("Box " + side);
      await expect(pane(other).getByText("Box " + side, { exact: true })).toBeVisible();
      await expect(input).toBeFocused();
      await here.locator('[data-ink-tool="pen"]').click();
    }
    await expectPending(page);
    await page.locator("[data-pane-swap]").click();
    const check = async () => {
      for (const side of ["A", "B"]) {
        await expect(pane(side).locator(".page-text-content")).toHaveText(["Box A", "Box B"]);
        await expect(pane(side).locator("[data-page-image] img")).toBeVisible();
      }
    };
    await check();
    if (process.env.ONDEN_LAYER_SHOT) await page.screenshot({ path: process.env.ONDEN_LAYER_SHOT });
    await goOnline(page, context);
    await expect.poll(imageX).toBeGreaterThan(initialX!);
    await expectNoPending(page);
    await expect.poll(async () => {
      const attrs = await (await page.request.get(`/api/nodes/${id}/attributes`)).json() as Attr[];
      const value = attrs.find(attr => attr.key === "page_text")?.value;
      return value && JSON.parse(value).pages.page.boxes.map((box: { text: string }) => box.text);
    }).toEqual(["Box A", "Box B"]);
    await page.reload();
    await check();
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("same PDF: both sides share offline strokes, new pages and their order after reconnect", async ({ page, context }) => {
  const { id, path, tab } = await splitNotebook(page);
  const file = { name: "lecture.pdf", mimeType: "application/pdf", buffer: Buffer.from(onePagePdf("Lecture")) };
  const uploaded = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
  expect(uploaded.ok()).toBe(true);
  const run = { id: "r1", kind: "pdf", file: (await uploaded.json()).url, from: 1, to: 1 };
  const value = JSON.stringify({ version: 1, runs: [run] });
  expect((await page.request.put(`${path}/attributes/note_pages`, { ...H, data: { value, value_type: "text" } })).ok()).toBe(true);
  const pane = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane`);
  const keys = (side: string) => pane(side).locator("[data-page-key]").evaluateAll(rows => rows.map(el => el.getAttribute("data-page-key")));
  const { draw, painted } = notebookCanvases(page);
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    for (const side of ["A", "B"]) {
      await expect(pane(side).locator(".pdf-text-layer span").first()).toHaveText("Lecture");
      await expect.poll(() => keys(side)).toEqual(["r1:1"]);
      expect(await painted(side, 0.25)).toBe(false);
    }
    await goOffline(page, context);
    await draw("A", 0.25);
    await expect.poll(() => painted("B", 0.25)).toBe(true);
    await draw("B", 0.45);
    await expect.poll(() => painted("A", 0.45)).toBe(true);
    await pane("A").locator("[data-pdf-more]").first().click();
    await page.locator("[data-page-add]").click();
    await page.locator('[data-add-page-kind="blank"]').click();
    await expect.poll(() => keys("A")).toHaveLength(2);
    const order = await keys("A");
    await expect.poll(() => keys("B")).toEqual(order);
    await expectPending(page);
    await page.locator("[data-pane-swap]").click();
    await goOnline(page, context);
    await expectNoPending(page);
    await expect.poll(async () => {
      const attrs = await (await page.request.get(`${path}/attributes`)).json() as Attr[];
      const read = (key: string) => JSON.parse(attrs.find(row => row.key === key)?.value ?? "null");
      return [read("note_ink")?.morePages?.pages?.["r1:1"]?.doc?.strokes.length, read("note_pages")?.runs];
    }).toEqual([2, [run, { kind: "blank", id: order[1] }]]);
    await page.reload();
    for (const side of ["A", "B"]) {
      await expect.poll(() => keys(side)).toEqual(order);
      for (const band of [0.25, 0.45]) await expect.poll(() => painted(side, band)).toBe(true);
    }
  } finally {
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

for (const layout of ["single", "multipage", "PDF"]) test(`merged ink on reconnect appears on both open pages without reloading (${layout})`, async ({ page, context, browser }, info) => {
  const { id, tab, path } = await splitNotebook(page);
  const order = layout === "PDF" ? ["r1:1", "extra"] : layout === "multipage" ? ["extra", "page"] : ["page"];
  if (layout === "PDF") {
    const file = { name: "lecture.pdf", mimeType: "application/pdf", buffer: Buffer.from(onePagePdf("Lecture")) };
    const uploaded = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
    expect(uploaded.ok()).toBe(true);
    const run = { id: "r1", kind: "pdf", file: (await uploaded.json()).url, from: 1, to: 1 };
    const value = JSON.stringify({ version: 1, runs: [run, { id: "extra", kind: "blank" }] });
    expect((await page.request.put(`${path}/attributes/note_pages`, { ...H, data: { value, value_type: "text" } })).ok()).toBe(true);
  } else if (layout === "multipage") {
    const doc = { version: 1, strokes: [], erased: {}, page: { width: 1000 } };
    const extra = { key: "extra", background: { kind: "blank" }, size: { width: 1000, height: 1400 }, doc };
    const value = JSON.stringify({ ...doc, morePages: { version: 1, pages: { extra }, order } });
    expect((await page.request.put(`${path}/attributes/note_ink`, { ...H, data: { value, value_type: "text" } })).ok()).toBe(true);
  }
  const checkOrder = async (client: Page) => {
    if (layout === "single") return;
    for (const side of ["A", "B"]) {
      const pane = client.locator(`[data-pane-id=${side}] .handwriting-pane`);
      if (layout === "PDF") await expect(pane.locator(".pdf-text-layer span").first()).toHaveText("Lecture");
      await expect.poll(() => pane.locator("[data-page-key]").evaluateAll(rows => rows.map(el => el.getAttribute("data-page-key")))).toEqual(order);
    }
  };
  const { storageState, baseURL } = info.project.use;
  const other = await browser.newContext({ storageState, baseURL, viewport: { width: 1600, height: 900 } });
  const remote = await other.newPage();
  const local = notebookCanvases(page);
  const peer = notebookCanvases(remote);
  const url = `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`;
  const strokeIds = async (client: Page) => {
    const doc = await fetchInkDoc(client, id, "note_ink");
    const sheet = layout === "single" ? doc : doc?.morePages?.pages[order[0]!]?.doc;
    return sheet?.strokes.map(s => s.id) ?? [];
  };
  const bands = () => Promise.all(["A", "B"].map(side => Promise.all([0.2, 0.6].map(y => local.painted(side, y)))));
  try {
    await ready(page, url);
    await ready(remote, url);
    await checkOrder(page);
    await checkOrder(remote);
    for (const view of [local, peer]) {
      for (const side of ["A", "B"]) await expect(view.surface(side)).toBeVisible();
    }
    await expectNoPending(page);
    await goOffline(page, context);
    await local.draw("A", 0.2);
    await expectPending(page);
    await peer.draw("B", 0.6);
    await expect.poll(() => strokeIds(remote)).toHaveLength(1);
    const [remoteId] = await strokeIds(remote);
    await page.locator("[data-pane-swap]").click();
    await expect.poll(bands).toEqual([[true, false], [true, false]]);
    await goOnline(page, context);
    await expectNoPending(page, { timeout: 15_000 });
    await expect.poll(() => strokeIds(page)).toHaveLength(2);
    const merged = await strokeIds(page);
    expect(new Set(merged).size).toBe(2);
    expect(merged).toContain(remoteId);
    await expect.poll(bands, { timeout: 15_000, message: `Both pages should paint the two saved strokes ${merged.join(", ")}` })
      .toEqual([[true, true], [true, true]]);
    await checkOrder(page);
    await page.screenshot({ path: info.outputPath("both-merged.png") });
    await local.draw("B", 0.4);
    await expect.poll(() => strokeIds(page)).toHaveLength(3);
    const continued = await strokeIds(page);
    expect(new Set(continued).size).toBe(3);
    expect(continued).toEqual(expect.arrayContaining(merged));
    if (layout !== "single") {
      const saved = await fetchInkDoc(page, id, "note_ink");
      expect(saved?.morePages?.order).toEqual(layout === "PDF" ? ["r1:1"] : order);
      expect(saved?.strokes).toEqual([]);
    }
    await checkOrder(page);
    await expect.poll(() => Promise.all(["A", "B"].map(side => local.painted(side, 0.4)))).toEqual([true, true]);
    await expect.poll(bands).toEqual([[true, true], [true, true]]);
    await expectNoPending(page);
    // The peer has sent nothing since its first stroke. Both of its open
    // panes must receive the other two from sync alone, then keep all three.
    const peerBands = () => Promise.all(["A", "B"].map(side => Promise.all([0.2, 0.4, 0.6].map(y => peer.painted(side, y)))));
    await expect.poll(peerBands, { timeout: 15_000 }).toEqual([[true, true, true], [true, true, true]]);
    await remote.screenshot({ path: info.outputPath("peer-open.png") });
    await peer.draw("A", 0.8);
    await expect.poll(() => strokeIds(remote)).toHaveLength(4);
    expect(await strokeIds(remote)).toEqual(expect.arrayContaining(continued));
    await expect.poll(() => Promise.all(["A", "B"].map(side => local.painted(side, 0.8))), { timeout: 15_000 }).toEqual([true, true]);
  } finally {
    await other.close();
    await context.setOffline(false);
    await closeSideBySide(page.request, context);
  }
});

test("remote page order: both open panes move the same PDF page and keep its strokes", async ({ page, context, browser }, info) => {
  const { id, tab, path } = await splitNotebook(page);
  const file = { name: "lecture.pdf", mimeType: "application/pdf", buffer: Buffer.from(onePagePdf("Lecture")) };
  const uploaded = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
  expect(uploaded.ok()).toBe(true);
  const pdf = { id: "r1", kind: "pdf", file: (await uploaded.json()).url, from: 1, to: 1 };
  const blank = { id: "extra", kind: "blank" };
  const before = JSON.stringify({ version: 1, runs: [pdf, blank] });
  const after = JSON.stringify({ version: 1, runs: [blank, pdf] });
  const endpoint = `${path}/attributes/note_pages`;
  expect((await page.request.put(endpoint, { ...H, data: { value: before, value_type: "text" } })).ok()).toBe(true);
  const { storageState, baseURL } = info.project.use;
  const other = await browser.newContext({ storageState, baseURL });
  const pane = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane`);
  const order = () => Promise.all(["A", "B"].map(side => pane(side).locator("[data-page-key]").evaluateAll(rows => rows.map(el => el.getAttribute("data-page-key")))));
  const paper = notebookCanvases(page, "r1:1");
  const strokes = async () => (await fetchInkDoc(page, id, "note_ink"))?.morePages?.pages["r1:1"]?.doc.strokes ?? [];
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    const origin = await page.evaluate(() => performance.timeOrigin);
    await expect.poll(order).toEqual([["r1:1", "extra"], ["r1:1", "extra"]]);
    for (const side of ["A", "B"]) await expect(paper.surface(side)).toBeVisible();
    await paper.draw("A", 0.25);
    await expect.poll(strokes).toHaveLength(1);
    await expectNoPending(page);
    const original = await strokes();
    await page.screenshot({ path: info.outputPath("before-order.png") });
    const result = await other.request.put(endpoint, { ...H, data: { value: after, value_type: "text", base_value: before } });
    expect(result.ok()).toBe(true);
    expect((await result.json()).value).toBe(after);
    await expect.poll(order, { timeout: 15_000 }).toEqual([["extra", "r1:1"], ["extra", "r1:1"]]);
    for (const side of ["A", "B"]) {
      await expect(paper.surface(side)).toBeInViewport();
      await expect(pane(side).locator(".pdf-text-layer span").first()).toHaveText("Lecture");
      await expect.poll(() => paper.painted(side, 0.25)).toBe(true);
    }
    expect(await strokes()).toEqual(original);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    await page.screenshot({ path: info.outputPath("after-order.png") });
    await pane("B").getByRole("button", { name: /^Undo|復原/ }).first().click();
    await expect.poll(strokes).toHaveLength(0);
    await pane("A").getByRole("button", { name: /^Redo|重做/ }).first().click();
    await expect.poll(strokes).toEqual(original);
    await expectNoPending(page);
    await expect.poll(order).toEqual([["extra", "r1:1"], ["extra", "r1:1"]]);
  } finally {
    await other.close();
    await closeSideBySide(page.request, context);
  }
});

for (const move of ["none", "before ink", "after ink"]) {
  const title = move === "none" ? "listed PDF: first remote stroke appears in both open panes without reloading"
    : `remote page order: reconnect after moving the PDF ${move} shows the first stroke in both panes`;
  test(title, async ({ page, browser }, info) => {
    const { id, tab, path } = await splitNotebook(page);
    const file = { name: "first.pdf", mimeType: "application/pdf", buffer: Buffer.from(onePagePdf("First")) };
    const upload = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
    expect(upload.ok()).toBe(true);
    const run = { id: "r1", kind: "pdf", file: (await upload.json()).url, from: 1, to: 1 };
    const blank = { id: "extra", kind: "blank" };
    const value = JSON.stringify({ version: 1, runs: move === "none" ? [run] : [run, blank] });
    expect((await page.request.put(`${path}/attributes/note_pages`, { ...H, data: { value, value_type: "text" } })).ok()).toBe(true);
    const { storageState, baseURL } = info.project.use;
    const other = await browser.newContext({ storageState, baseURL, viewport: { width: 1600, height: 900 } });
    const remote = await other.newPage();
    const local = notebookCanvases(page, "r1:1"), peer = notebookCanvases(remote, "r1:1");
    const url = `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`;
    try {
      await ready(page, url);
      await ready(remote, url);
      for (const view of [local, peer]) {
        for (const side of ["A", "B"]) await expect(view.surface(side).locator("canvas").first()).toBeVisible();
      }
      await expectNoPending(page);
      expect(await fetchInkDoc(page, id, "note_ink")).toBeNull();
      const origin = await page.evaluate(() => performance.timeOrigin);
      const writes: string[] = [];
      page.on("request", req => {
        if (req.method() === "PUT" && new URL(req.url()).pathname === `${path}/attributes/note_ink`) writes.push(req.url());
      });
      const movePage = async () => {
        const after = JSON.stringify({ version: 1, runs: [blank, run] });
        const result = await other.request.put(`${path}/attributes/note_pages`, { ...H, data: { value: after, value_type: "text", base_value: value } });
        expect(result.ok()).toBe(true);
        expect((await result.json()).value).toBe(after);
      };
      if (move !== "none") await goOffline(page, page.context());
      if (move === "before ink") await movePage();
      await peer.draw("A", 0.35);
      await expect.poll(async () => (await fetchInkDoc(remote, id, "note_ink"))?.morePages?.pages["r1:1"]?.doc.strokes.length).toBe(1);
      if (move === "after ink") await movePage();
      if (move !== "none") {
        await goOnline(page, page.context());
        for (const side of ["A", "B"]) {
          const sheets = page.locator(`[data-pane-id=${side}] .handwriting-pane [data-page-key]`);
          await expect.poll(() => sheets.evaluateAll(rows => rows.map(el => el.getAttribute("data-page-key"))), { timeout: 15_000 }).toEqual(["extra", "r1:1"]);
        }
      }
      await expect.poll(() => Promise.all(["A", "B"].map(side => local.painted(side, 0.35))), { timeout: 15_000 }).toEqual([true, true]);
      await expect.poll(() => Promise.all(["A", "B"].map(side => peer.painted(side, 0.35))), { timeout: 15_000 }).toEqual([true, true]);
      expect((await fetchInkDoc(page, id, "note_ink"))?.morePages?.pages["r1:1"]?.doc.strokes).toHaveLength(1);
      await expectNoPending(page);
      expect(writes).toEqual([]);
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
      await page.screenshot({ path: info.outputPath("first-remote-stroke.png") });
    } finally {
      await page.context().setOffline(false);
      await other.close();
      await closeSideBySide(page.request, page.context());
    }
  });
}

for (const drawing of [false, true]) test(`same-key PDF replacement: ${drawing ? "keep the unfinished stroke across reload" : "both old panes stop accepting strokes until reopened"}`, async ({ page, context, browser }, info) => {
  const { id, tab, path } = await splitNotebook(page);
  const endpoint = `${path}/attributes/note_pages`;
  const upload = async (line: string) => {
    const file = { name: `${line}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(onePagePdf(line)) };
    const result = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
    expect(result.ok()).toBe(true);
    return JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: (await result.json()).url, from: 1, to: 1 }] });
  };
  const before = await upload("OldLecture"), after = await upload("NewLecture");
  expect((await page.request.put(endpoint, { ...H, data: { value: before, value_type: "text" } })).ok()).toBe(true);
  const { storageState, baseURL } = info.project.use;
  const other = await browser.newContext({ storageState, baseURL });
  const pane = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane`);
  const title = (side: string) => pane(side).locator(".pdf-text-layer span").first();
  const paper = notebookCanvases(page, "r1:1");
  const writes: string[] = [];
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    for (const side of ["A", "B"]) {
      await expect(title(side)).toHaveText("OldLecture");
      await expect(paper.surface(side)).toBeVisible();
    }
    await expectNoPending(page);
    page.on("request", req => {
      if (req.method() === "PUT" && new URL(req.url()).pathname === `${path}/attributes/note_ink`) writes.push(req.url());
    });
    const pen = (await paper.surface("B").boundingBox())!;
    const x = pen.x + pen.width / 3, y = pen.y + pen.height * 0.35;
    if (drawing) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 80, y + 10, { steps: 8 });
    }
    const file = JSON.parse(after).runs[0].file;
    const confirmed = page.waitForResponse(async response => response.request().method() === "GET"
      && response.url().includes(`${path}/attributes?`) && response.ok() && (await response.text()).includes(file));
    const result = await other.request.put(endpoint, { ...H, data: { value: after, value_type: "text", base_value: before } });
    expect(result.ok()).toBe(true);
    expect((await result.json()).value).toBe(after);
    await confirmed;
    const copy = page.locator(".failed-write-recovery .fwr-card");
    if (drawing) {
      await page.mouse.move(x + 125, y, { steps: 12 });
      await page.mouse.up();
      await expect(copy).toHaveCount(1);
      await expect(copy).toContainText(/PDF/);
    }
    for (const side of ["A", "B"]) {
      await expect(pane(side).getByRole("status").filter({ hasText: /PDF.*replaced|換了 PDF/ })).toBeVisible({ timeout: 15_000 });
      await expect(title(side)).toHaveText("OldLecture");
      await expect(paper.surface(side)).toHaveCount(0);
      const box = (await pane(side).locator('[data-page-key="r1:1"]').boundingBox())!;
      const x = box.x + box.width / 3, y = box.y + box.height * 0.35;
      await drawStroke(page, [[x, y], [x + 80, y + 10], [x + 125, y]]);
    }
    await page.screenshot({ path: info.outputPath("replaced-read-only.png") });
    await page.reload();
    if (drawing) {
      await expect(copy).toHaveCount(1);
      await expect(copy).toContainText(/PDF/);
      await page.screenshot({ path: info.outputPath("recovery-reload.png") });
      expect(await clearRecoveryCopies(page)).toBe(1);
    }
    for (const side of ["A", "B"]) {
      await expect(title(side)).toHaveText("NewLecture");
      await expect(paper.surface(side)).toBeVisible();
      expect(await paper.painted(side, 0.35)).toBe(false);
    }
    expect(writes).toEqual([]);
    expect(await fetchInkDoc(page, id, "note_ink")).toBeNull();
    await paper.draw("B", 0.25);
    await expect.poll(() => paper.painted("A", 0.25)).toBe(true);
    await expect.poll(async () => (await fetchInkDoc(page, id, "note_ink"))?.morePages?.pages["r1:1"]?.doc.strokes.length).toBe(1);
  } finally {
    await other.close();
    await closeSideBySide(page.request, context);
  }
});

test("same-key PDF replacement found after reconnect: both panes lock, nothing is written after the notice, the offline stroke is not lost", async ({ page, context, browser }, info) => {
  const { id, tab, path } = await splitNotebook(page);
  const endpoint = `${path}/attributes/note_pages`;
  const upload = async (line: string) => {
    const file = { name: `${line}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(onePagePdf(line)) };
    const result = await page.request.post("/api/media", { headers: PAGE, multipart: { file } });
    expect(result.ok()).toBe(true);
    return JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: (await result.json()).url, from: 1, to: 1 }] });
  };
  const before = await upload("OldLecture"), after = await upload("NewLecture");
  expect((await page.request.put(endpoint, { ...H, data: { value: before, value_type: "text" } })).ok()).toBe(true);
  const { storageState, baseURL } = info.project.use;
  const other = await browser.newContext({ storageState, baseURL });
  const pane = (side: string) => page.locator(`[data-pane-id=${side}] .handwriting-pane`);
  const paper = notebookCanvases(page, "r1:1");
  const writes: string[] = [];
  try {
    await ready(page, `/?view=notes&node=${id}&lens=editor&tab=${tab}&right=note:${id}:${tab}`);
    for (const side of ["A", "B"]) await expect(paper.surface(side)).toBeVisible();
    await expectNoPending(page);
    await goOffline(page, context);
    await paper.draw("B", 0.35);
    await expectPending(page);
    const result = await other.request.put(endpoint, { ...H, data: { value: after, value_type: "text", base_value: before } });
    expect(result.ok()).toBe(true);
    page.on("request", req => {
      if (req.method() === "PUT" && new URL(req.url()).pathname === `${path}/attributes/note_ink`) writes.push(req.url());
    });
    await goOnline(page, context);
    // The queue is sending the offline stroke while the page learns of the new file, so the first read of the server may be
    // refused: the notebook asks again rather than dropping the news.
    for (const side of ["A", "B"]) {
      await expect(pane(side).getByRole("status").filter({ hasText: /PDF.*replaced|換了 PDF/ })).toBeVisible({ timeout: 20_000 });
      await expect(paper.surface(side)).toHaveCount(0);
    }
    await expectNoPending(page, { timeout: 15_000 });
    const seen = writes.length;
    const box = (await pane("A").locator('[data-page-key="r1:1"]').boundingBox())!;
    await drawStroke(page, [[box.x + box.width / 3, box.y + box.height * 0.6], [box.x + box.width / 3 + 80, box.y + box.height * 0.6 + 10]]);
    await page.waitForTimeout(1500);
    expect(writes.length, "nothing is saved after the notice").toBe(seen);
    // The stroke drawn offline is on the server or in recovery, never dropped.
    const saved = (await fetchInkDoc(page, id, "note_ink"))?.morePages?.pages["r1:1"]?.doc.strokes.length ?? 0;
    const kept = await page.locator(".failed-write-recovery .fwr-card").count();
    expect(saved + kept).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath("replaced-after-reconnect.png") });
  } finally {
    await context.setOffline(false);
    await other.close();
    await closeSideBySide(page.request, context);
  }
});
