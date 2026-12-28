// 移動區塊：一則有圖片、表格和兩個小節的筆記。桌面：把手停上去整塊框起來、拖動時的落點空位、表格、段落選單的上移／下移；
// 手機：點圖片出現兩個箭頭、點表格後工具列的上移／下移。最後兩步換深色、換 820 寬（工具固定跑 390 與 1440）。

const NOTE = (src) => `![照片](${src})\n\n圖片下面的段落。\n\n| 菜 | 價 |\n| - | - |\n| 麵 | 80 |\n\n## 第一節\n\n第一節的內文。\n\n## 第二節\n\n第二節的內文。`;

const picture = (page) => page.locator(".cm-embed img.cm-md-image").first();
const handle = (page) => page.locator(".md-paragraph-handle");
const centre = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, bottom: box.y + box.height }; };
/** The mouse on `over`, then on the handle that shows beside it. */
async function onHandle(page, over) {
  await page.mouse.move(5, 5);
  await handle(page).waitFor({ state: "detached" });
  const at = await centre(over);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await handle(page).waitFor();
  const grip = await centre(handle(page));
  await page.mouse.move(grip.x, grip.y, { steps: 4 });
  return grip;
}

/** A new note from `markdown` (SRC: an uploaded picture's address), opened once it is saved. */
async function openNote(page, base, title, markdown) {
  const id = await page.evaluate(async ([name, template]) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1200, height: 500 });
    const g = canvas.getContext("2d");
    g.fillStyle = "#789"; g.fillRect(0, 0, 1200, 500);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
    const form = new FormData(); form.append("file", new File([blob], "wide.png", { type: "image/png" }));
    const { url } = await (await fetch("/api/media", { method: "POST", body: form })).json();
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: name, markdown: template.replaceAll("SRC", url) }) });
    return (await r.json()).id;
  }, [title, markdown]);
  for (let i = 0; i < 60; i++) {
    const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
    if (!state.unsaved && state.lastSavedAt !== null) break;
    await page.waitForTimeout(400);
  }
  await page.goto(`${base}?view=notes&node=${id}`);
  await picture(page).waitFor({ timeout: 60_000 });
}

/** Tap (phone and tablet) or point at (desktop) the note's first picture. */
async function onPicture(page, phone) {
  // A mouse in a window this narrow has neither the handle nor the arrows.
  if (!phone) { if (page.viewportSize().width > 900) await onHandle(page, picture(page)); return; }
  await picture(page).tap();
  await page.locator(".cm-block-nudge button[aria-label='下移']").waitFor();
}

const CROWDED = `開頭的段落。\n![甲](SRC)\n${"緊接著圖片的字，會一直寫下去。".repeat(6)}\n\n結尾。`;
const PAIR = "![甲](SRC) ![乙](SRC)\n\n結尾。";

export default {
  name: "移動區塊",
  open: "?view=notes",
  steps: [
    ["打開有圖片和表格的筆記", async (page, { base }) => {
      const id = await page.evaluate(async (template) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 240, height: 120 });
        const g = canvas.getContext("2d");
        g.fillStyle = "#789"; g.fillRect(0, 0, 240, 120);
        const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
        const form = new FormData(); form.append("file", new File([blob], "photo.png", { type: "image/png" }));
        const { url } = await (await fetch("/api/media", { method: "POST", body: form })).json();
        const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "移動區塊示範", markdown: template.replace("SRC", url) }) });
        return (await r.json()).id;
      }, NOTE("SRC"));
      for (let i = 0; i < 60; i++) {
        const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
        if (!state.unsaved && state.lastSavedAt !== null) break;
        await page.waitForTimeout(400);
      }
      await page.goto(`${base}?view=notes&node=${id}`);
      await picture(page).waitFor({ timeout: 60_000 });
    }],
    ["圖片：手機點一下出現箭頭，桌面停在把手上整塊框起來", async (page, { phone }) => {
      if (phone) await picture(page).tap();
      else await onHandle(page, picture(page));
      await page.locator(phone ? ".cm-block-nudge button[aria-label='下移']" : ".cm-block-mark").waitFor();
    }],
    ["手機按下移；桌面拖住，落點讓出空位", async (page, { phone }) => {
      if (phone) { await page.locator(".cm-block-nudge button[aria-label='下移']").tap(); return; }
      const paragraph = await centre(page.locator(".cm-line", { hasText: "圖片下面的段落" }));
      await page.mouse.down();
      await page.mouse.move(400, paragraph.bottom + 2, { steps: 8 });
      await page.locator(".cm-block-slot").waitFor();
    }],
    ["表格：手機點表格用工具列；桌面放手後停在表格的把手上", async (page, { phone }) => {
      if (phone) { await page.locator(".cm-table td").first().tap(); await page.locator(".md-mobile-toolbar").waitFor(); return; }
      await page.mouse.up();
      await onHandle(page, page.locator(".cm-table").first());
    }],
    ["上移／下移：手機按工具列，桌面打開段落選單", async (page, { phone }) => {
      if (phone) { await page.locator(".md-mobile-toolbar").getByRole("button", { name: "下移", exact: true }).click(); return; }
      await handle(page).click();
      await page.getByRole("menuitem", { name: /下移/ }).waitFor();
    }],
    ["小節：桌面停在標題的把手上", async (page, { phone }) => {
      if (phone) { await picture(page).tap(); return; }
      await page.keyboard.press("Escape");
      await onHandle(page, page.locator(".cm-line", { hasText: "第一節" }).first());
    }],
    ["深色：手機點圖片，桌面停在圖片的把手上", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      if (!phone) await onHandle(page, picture(page));
      else await page.locator(".cm-block-nudge button[aria-label='下移']").waitFor();
    }],
    ["820 寬：點圖片", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 820, height: 1180 });
      if (phone) await picture(page).tap();
    }],
    ["圖片上下都緊接著字（820 寬淺色）", async (page, { base, phone }) => {
      await openNote(page, base, "緊貼文字的圖片", CROWDED);
      await onPicture(page, phone);
    }],
    ["緊貼文字：820 寬深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["緊貼文字：390 寬淺色（桌面 1440 淺色）", async (page, { base, phone, width }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize(phone ? { width, height: 844 } : { width, height: 900 });
      await openNote(page, base, "緊貼文字的圖片二", CROWDED);
      await onPicture(page, phone);
    }],
    ["緊貼文字：深色", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      if (!phone) await onHandle(page, picture(page));
      else await page.locator(".cm-block-nudge button[aria-label='下移']").waitFor();
    }],
    ["同一行兩張圖片：只有一個框", async (page, { base, phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await openNote(page, base, "一行兩張圖片", PAIR);
      await onPicture(page, phone);
    }],
    ["點別處：框和箭頭都收掉", async (page, { phone }) => {
      if (phone) await page.getByText("結尾。").tap();
      else await page.mouse.move(5, 5);
      await page.locator(".cm-block-mark").waitFor({ state: "hidden" });
    }],
  ],
};
