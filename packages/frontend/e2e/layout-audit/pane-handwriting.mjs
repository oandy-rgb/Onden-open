// After npm run build:browser. Fresh browser storage, real note views and note_ink writes.
import assert from "node:assert/strict";
import { join, parse } from "node:path";
import { launch, startSite, openApp, waitSaved } from "./env.mjs";

const browser = await launch(), site = await startSite();
try {
  const { page, context, errors } = await openApp(browser, site, { width: 1600, height: 900 }, { seed: false });
  const make = title => page.evaluate(async title => {
    async function request(path, body) {
      const response = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
      if (!response.ok) throw Error(path + " " + response.status);
      return response.json();
    }
    const { id } = await request("/api/nodes", { title, markdown: "文字和筆跡" });
    const path = "/api/nodes/" + id + "/views";
    await request(path, { name: "手寫", layout: "handwriting" });
    const tab = (await request(path)).views.find(view => view.layout === "handwriting").id;
    return { id, tab };
  }, title);
  const a = await make("觀察紀錄"), b = await make("筆記本");
  await waitSaved(page);
  const open = (tab, right) => page.goto(site.base + "?view=notes&lens=editor&node=" + a.id + (tab ? "&tab=" + tab : "") + "&right=note:" + right.id + ":" + right.tab);
  const pane = id => page.locator("[data-pane-id=" + id + "]");
  const paper = id => pane(id).locator(".handwriting-pane .page-ink-surface").first();
  const sameSizeAndPosition = (a, b) => {
    for (const part of ["strip", "tools", "paper"]) {
      for (const key of ["y", "height", "width"]) {
        assert.ok(Math.abs(a[part][key] - b[part][key]) <= 1, part + " " + key);
      }
      const inset = layout => layout[part].x - layout.strip.x;
      assert.ok(Math.abs(inset(a) - inset(b)) <= 1, part + " left inset");
    }
  };
  const checkPair = async swapped => {
    assert.equal(await page.locator(".app-topbar [data-pane-swap]").count(), 1);
    const measure = async id => {
      const box = async selector => {
        const element = pane(id).locator(selector).first();
        await element.waitFor();
        const { x, y, width, height } = await element.boundingBox();
        return { x, y, width, height };
      };
      await box(".split-pane-name");
      await box(".view-tab--add");
      await box('[data-slot="more"] button');
      await box('.view-tabs [role="tab"][data-tab-key][aria-selected="true"]');
      return { strip: await box(".center-lens-bar"), tools: await box(".ink-note-toolbar"), paper: await box(".page-ink-surface") };
    };
    const [a, b] = await Promise.all(["A", "B"].map(measure));
    console.log({ swapped, a, b });
    assert.equal(a.strip.x > b.strip.x, swapped);
    const info = await page.locator(".info-panel:visible").boundingBox();
    assert.ok(info && info.x >= Math.max(a.strip.x + a.strip.width, b.strip.x + b.strip.width));
    assert.ok(Math.abs(a.strip.x - b.strip.x) <= a.strip.width + 6);
    sameSizeAndPosition(a, b);
  };
  const draw = async (id, offset = 110) => {
    const surface = paper(id);
    await surface.waitFor();
    // Draw on the visible top of each page without scrolling one paper independently.
    const box = await surface.boundingBox();
    const x = box.x + box.width / 3, y = box.y + offset;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 85, y + 45, { steps: 14 });
    await page.mouse.up();
  };
  const saved = async (note, count, text = "") => {
    await page.waitForFunction(async ({ id, count, text }) => {
      const path = "/api/nodes/" + id;
      const rows = await (await fetch(path + "/attributes?keys=note_ink")).json();
      const ink = rows.find(row => row.key === "note_ink")?.value ?? "";
      return (ink.match(/"points"/g) ?? []).length === count && (!text || (await (await fetch(path)).json()).markdown.includes(text));
    }, { id: note.id, count, text }, { polling: 350 });
    await waitSaved(page);
  };
  await open(null, a);
  const editor = pane("A").locator(".cm-content[contenteditable=true]").first();
  await editor.click();
  await page.keyboard.insertText("同篇並排");
  await draw("B");
  await saved(a, 1, "同篇並排");
  console.log("same note: text and handwriting persisted");
  await open(a.tab, b);
  await paper("A").waitFor();
  await draw("B");
  await saved(b, 1);
  await checkPair(false);
  const shortcut = () => page.evaluate(() => window.ondenPenShortcut("s-pen-button"));
  assert.equal(await shortcut(), true);
  await pane("B").locator(".ink-note--eraser").waitFor();
  assert.equal(await pane("A").locator(".ink-note--eraser").count(), 0);
  await page.locator("[data-pane-swap]").click();
  await draw("A");
  await saved(a, 2, "同篇並排");
  await saved(b, 1);
  assert.equal(await pane("B").locator(".ink-note--eraser").count(), 1);
  await checkPair(true);
  console.log("two papers: independent tools, strokes and swapped positions");
  if (process.env.ONDEN_SHOT) await page.screenshot({ path: process.env.ONDEN_SHOT });
  await page.reload();
  await Promise.all([paper("A").waitFor(), paper("B").waitFor()]);
  await saved(a, 2, "同篇並排");
  await saved(b, 1);
  const divider = page.locator(".split-divider");
  const sizes = [];
  for (const [x, edge] of [[1, "left"], [1599, "right"]]) {
    const handle = await divider.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, 300);
    await page.mouse.down();
    await page.mouse.move(x, 300, { steps: 5 });
    await page.mouse.up();
    // A swap is encoded in the URL on reload. Identify the actual edge
    // by position and wait for the book's ResizeObserver to fit the paper.
    const narrow = await page.waitForFunction(edge => {
      const rows = [...document.querySelectorAll(".split-root .center-lens-bar")]
        .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
      if (rows.length !== 2) return false;
      const row = rows[edge === "left" ? 0 : 1];
      if (Math.abs(row.getBoundingClientRect().width - 360) > 1) return false;
      const host = row.closest("[data-pane-id]");
      const book = host.querySelector(".pagebook-scroll");
      const gutter = parseFloat(getComputedStyle(book.querySelector(".pagebook-pages")).paddingLeft);
      const sheet = book.querySelector(".page-ink-surface").getBoundingClientRect();
      return Math.abs(sheet.width + gutter * 2 - book.clientWidth) <= 1 && host.dataset.paneId;
    }, edge);
    const id = await narrow.jsonValue();
    for (const side of ["A", "B"]) {
      const row = pane(side).locator(".center-lens-bar");
      const box = await row.boundingBox();
      for (const button of [".view-tab--add", '[data-slot="more"] button']) {
        const control = await row.locator(button).first().boundingBox();
        assert.ok(control && control.x >= box.x && control.x + control.width <= box.x + box.width);
      }
    }
    const host = pane(id);
    const left = edge === "left";
    assert.equal(await host.locator(".split-pane-name").getAttribute("title"), left ? "筆記本" : "觀察紀錄");
    const strip = await host.locator(".center-lens-bar").boundingBox();
    const tools = host.locator(".ink-note-toolbar");
    const bar = await tools.boundingBox();
    const sheet = await paper(id).boundingBox();
    const book = await host.locator(".pagebook-scroll").boundingBox();
    for (const part of [bar, book, sheet]) {
      assert.ok(part.x >= strip.x && part.x + part.width <= strip.x + strip.width, edge + " horizontal bounds");
    }
    assert.ok(strip.y + strip.height <= book.y && book.y <= sheet.y);
    assert.ok(sheet.y + sheet.height <= book.y + book.height);
    assert.ok(book.y + book.height <= bar.y && bar.y + bar.height <= page.viewportSize().height);
    // The middle tools may scroll. Pen and both history buttons must be usable
    // without scrolling, on either side of the divider.
    const history = tools.locator(".ink-toolbar-group--history button");
    assert.equal(await history.count(), 2);
    const pen = tools.locator('[data-ink-tool="pen"]');
    const marker = tools.locator('[data-ink-tool="highlighter"]');
    for (const tool of [pen, marker, ...await history.all()]) {
      const box = await tool.boundingBox();
      assert.ok(box.x >= bar.x && box.x + box.width <= bar.x + bar.width);
      assert.ok(box.y >= bar.y && box.y + box.height <= bar.y + bar.height);
    }
    console.log(edge, { id, bar, sheet });
    sizes.push({ strip, tools: bar, paper: sheet });
    await marker.click();
    assert.equal(await marker.getAttribute("aria-pressed"), "true");
    await draw(id, 210);
    const target = left ? b : a;
    const strokes = left ? 2 : 3;
    await saved(target, strokes);
    await history.first().click();
    await saved(target, strokes - 1);
    await history.last().click();
    await saved(target, strokes);
    // While drawing the other note has two strokes: A after the initial swap, then B after its narrow edit.
    await saved(left ? a : b, 2);
    if (process.env.ONDEN_SHOT) {
      const { dir, name, ext } = parse(process.env.ONDEN_SHOT);
      await page.screenshot({ path: join(dir, name + "-" + edge + "-360" + ext) });
    }
  }
  sameSizeAndPosition(sizes[0], sizes[1]);
  await page.reload();
  await Promise.all([paper("A").waitFor(), paper("B").waitFor()]);
  await saved(a, 3, "同篇並排");
  await saved(b, 2);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("both views reload with the saved data");
} finally {
  await browser.close();
  await site.close();
}
