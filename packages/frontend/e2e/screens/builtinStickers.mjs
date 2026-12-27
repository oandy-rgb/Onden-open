// 內建貼紙（淺色；深色是 builtinStickersDark.mjs）：打開有手寫的筆記 → 打開貼紙面板（沒有自己貼紙的人直接在「內建」）→ 往下看其他組 → 搜尋 →
// 放三張在頁面上，後兩張有白邊。工具的寬螢幕那一欄改成平板直向（834×1112）。
const NOTE = "00000000-0000-4000-8000-0000000f0601";
const line = (id, points) => ({ id, points, color: "#15130d", size: 6, toolId: "pen" });

/** A write to the app's local server, tried again while it is still starting (404 from the static host). */
const post = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status < 300) return;
    if (r.status !== 404 || tries >= 40) throw new Error(`${method} ${path} → ${r.status}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}, { method, path, body });

const panel = (page) => page.locator("[data-sticker-panel]");
const openPanel = async (page) => {
  if (await panel(page).count() === 0) await page.locator("[data-sticker-panel-button]").first().click();
  await panel(page).locator("[data-sticker-tile]").first().waitFor();
};
/** Tap one built-in, then drag what landed to its own place (dx, dy in screen px). */
const place = (name, dx, dy) => async (page) => {
  await openPanel(page);
  await panel(page).getByRole("button", { name, exact: true }).click();
  const box = page.locator(".page-image-box--selected");
  await box.waitFor();
  const at = await box.boundingBox();
  const x = at.x + at.width / 2, y = at.y + at.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
};

export const steps = (scheme) => [
  ["打開有手寫的筆記", async (page, { phone }) => {
    await page.emulateMedia({ colorScheme: scheme });
    if (!phone) await page.setViewportSize({ width: 834, height: 1112 });
    await post(page, "POST", "/api/nodes", { id: NOTE, title: "內建貼紙（假資料）", markdown: "" });
    const ink = { version: 1, erased: {}, page: { width: 1000 }, strokes: [line("a", [[120, 150], [170, 115], [210, 165], [260, 120]]), line("b", [[120, 220], [600, 212]]), line("c", [[120, 280], [480, 288]])] };
    await post(page, "PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify(ink), value_type: "text" });
    await page.goto(`${page.url().split("?")[0]}?view=notes&node=${NOTE}&lens=editor`);
    await page.locator(".page-ink-surface").first().waitFor();
  }],
  ["打開貼紙面板（內建）", openPanel],
  ["往下到動物", (page) => panel(page).getByRole("button", { name: "蝴蝶" }).scrollIntoViewIfNeeded()],
  ["搜尋「旅行」", (page) => panel(page).getByRole("searchbox").fill("旅行")],
  ["清掉搜尋，回到分頁", async (page) => {
    await panel(page).getByRole("searchbox").fill("");
    await panel(page).getByRole("tab", { name: "內建" }).click();
    await panel(page).getByRole("button", { name: "大笑" }).scrollIntoViewIfNeeded();
  }, { still: "平板上面板回到打開時的樣子" }],
  ["放上愛心", place("愛心", -90, -60)],
  ["放上星星", place("星星", 60, -40)],
  ["這張開白邊，沿著圖案走", async (page) => {
    if (await panel(page).count()) await panel(page).getByRole("button", { name: "關閉" }).click();
    await page.locator("[data-page-sticker-more]").click();
    await page.locator("[data-page-sticker-edge]").click();
    await page.locator(".sticker-art-edge").first().waitFor();
  }],
  ["放上貓，也有白邊", place("貓", -20, 90)],
  ["關掉面板，看頁面上的三張", async (page) => {
    if (await panel(page).count()) await panel(page).getByRole("button", { name: "關閉" }).click();
    await page.keyboard.press("Escape");
  }],
];

export default { name: "內建貼紙（淺色）", open: "?view=notes", steps: steps("light") };
