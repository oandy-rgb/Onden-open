// 拖段落時落點讓出空位（只有電腦有把手；390 寬每一步都不做事）：停在把手上、拖短段落（連續 6 張是拖動的過程）、
// 整個小節、圖片、表格、放手、Esc，再換 1204 寬與深色。

const LONG = Array.from({ length: 12 }, (_, i) => `小節的第 ${i + 1} 段。`).join("\n\n");
const NOTE = `開頭的短段落。\n\n第二個段落。\n\n![照片](SRC)\n\n| 菜 | 價 |\n| - | - |\n| 麵 | 80 |\n\n## 短小節\n\n短小節的內文。\n\n## 另一節\n\n另一節的內文。\n\n## 很長的小節\n\n${LONG}`;

const PHONE = { still: "390 沒有把手，這支只看電腦" };
const handle = (page) => page.locator(".md-paragraph-handle");
const line = (page, text) => page.locator(".cm-content > .cm-line", { hasText: text }).first();
const picture = (page) => page.locator(".cm-content img.cm-md-image").first();
const table = (page) => page.locator(".cm-content .cm-table").first();

/** The mouse on `over`, then on the handle that shows beside it. */
async function onHandle(page, over) {
  await page.mouse.up();
  await page.mouse.move(5, 5);
  await handle(page).waitFor({ state: "detached" });
  // Only what is near the screen is drawn: each drag starts from the top of the note.
  await page.mouse.move(460, 330);
  await page.mouse.wheel(0, -20_000);
  await page.waitForTimeout(300);
  await over.scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await handle(page).waitFor({ state: "detached" });
  const box = await over.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 20), { steps: 4 });
  await handle(page).waitFor();
  const grip = await handle(page).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 4 });
}

/** Press the handle of `of` and hold the pointer just under `under`. */
async function dragTo(page, of, under) {
  await onHandle(page, of);
  await under.waitFor();
  const box = await under.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + box.height, { steps: 8 });
}

/** Where the line with words first after the open room stands (`words`: where that same line stands now). */
const under = (page, words) => page.evaluate((words) => {
  let el = words === null ? document.querySelector(".cm-block-slot")?.nextElementSibling : [...document.querySelectorAll(".cm-content > .cm-line")].find((line) => line.textContent === words);
  while (words === null && el && !el.textContent) el = el.nextElementSibling;
  return el ? { words: el.textContent, y: el.getBoundingClientRect().y } : null;
}, words);

const step = (name, desktop) => [name, async (page, ctx) => { if (!ctx.phone) await desktop(page, ctx); }, PHONE];

export default {
  name: "拖段落看得到落點",
  open: "?view=notes",
  steps: [
    ["打開筆記", async (page, { base }) => {
      const id = await page.evaluate(async (template) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 480, height: 260 });
        const g = canvas.getContext("2d");
        g.fillStyle = "#789"; g.fillRect(0, 0, 480, 260);
        g.fillStyle = "#fc6"; g.fillRect(60, 60, 140, 140);
        const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
        const form = new FormData(); form.append("file", new File([blob], "photo.png", { type: "image/png" }));
        const { url } = await (await fetch("/api/media", { method: "POST", body: form })).json();
        const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "拖動示範", markdown: template.replace("SRC", url) }) });
        return (await r.json()).id;
      }, NOTE);
      for (let i = 0; i < 60; i++) {
        const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
        if (!state.unsaved && state.lastSavedAt !== null) break;
        await page.waitForTimeout(400);
      }
      await page.goto(`${base}?view=notes&node=${id}`);
      await page.locator(".cm-content img.cm-md-image").first().waitFor({ timeout: 60_000 });
    }],
    step("把手停著", (page) => onHandle(page, line(page, "開頭的短段落"))),
    step("拖短段落 1：剛拿起來", async (page) => {
      const grip = await handle(page).boundingBox();
      await page.mouse.down();
      await page.mouse.move(grip.x + 40, grip.y + 30, { steps: 4 });
    }),
    ...[["2", () => "第二個段落"], ["3", picture], ["4", table], ["5", () => "短小節的內文"], ["6", null]].map(([n, to]) =>
      step(`拖短段落 ${n}：換一個落點`, async (page) => {
        // The last one goes back up the window: what is there has scrolled and is read from the screen.
        if (!to) { await page.mouse.move(460, 330, { steps: 8 }); return; }
        const found = to(page);
        const box = await (typeof found === "string" ? line(page, found) : found).boundingBox();
        await page.mouse.move(box.x + 120, box.y + box.height, { steps: 8 });
      })),
    step("放手：在那裡變實", (page) => page.mouse.up()),
    // A section may only land among headings.
    step("拖整個短小節：照畫面的樣子", async (page) => {
      await line(page, "另一節").scrollIntoViewIfNeeded();
      await dragTo(page, line(page, "另一節"), line(page, "短小節的內文"));
      const box = await line(page, "短小節").boundingBox();
      await page.mouse.move(box.x + 120, box.y, { steps: 6 });
      await page.locator(".cm-block-slot").waitFor();
    }),
    step("拖整個長小節：標題加段數", async (page) => {
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await dragTo(page, line(page, "很長的小節"), line(page, "短小節的內文"));
      const box = await line(page, "短小節").boundingBox();
      await page.mouse.move(box.x + 120, box.y, { steps: 6 });
      await page.locator(".cm-block-slot-more").waitFor();
    }),
    step("Esc：完全復原", async (page) => { await page.keyboard.press("Escape"); await page.mouse.up(); await page.mouse.move(5, 5); }),
    step("拖圖片", (page) => dragTo(page, picture(page), line(page, "第二個段落"))),
    step("拖表格", async (page) => { await page.mouse.up(); await dragTo(page, table(page), line(page, "第二個段落")); }),
    step("1204 寬：拖短段落", async (page) => {
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.setViewportSize({ width: 1204, height: 800 });
      await dragTo(page, line(page, "開頭的短段落"), line(page, "第二個段落"));
      await page.locator(".cm-block-slot").waitFor();
    }),
    step("1204 寬深色：拖圖片", async (page) => {
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.emulateMedia({ colorScheme: "dark" });
      await dragTo(page, picture(page), line(page, "第二個段落"));
    }),
    step("1440 寬深色：把手停著", async (page) => {
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.setViewportSize({ width: 1440, height: 900 });
      await onHandle(page, line(page, "第二個段落"));
    }),
    // Measured, where the note can scroll: what is under the room does not move again at the release.
    step("放手：空位下面那段不再動", async (page) => {
      await line(page, "另一節").scrollIntoViewIfNeeded();
      await dragTo(page, line(page, "另一節"), line(page, "短小節的內文"));
      const box = await line(page, "短小節").boundingBox();
      await page.mouse.move(box.x + 120, box.y, { steps: 6 });
      await page.locator(".cm-block-slot").waitFor({ timeout: 2_000 }).catch(() => {}); // the old build has no room
      const before = await under(page, null);
      await page.mouse.up();
      await page.waitForTimeout(500);
      if (!before) return;
      const after = await under(page, before.words);
      const off = Math.abs((after?.y ?? Infinity) - before.y);
      if (off > 2) throw new Error(`放手後「${before.words}」又動了 ${off.toFixed(1)}px`);
    }),
  ],
};
