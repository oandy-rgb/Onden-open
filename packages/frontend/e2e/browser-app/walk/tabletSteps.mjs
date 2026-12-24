// The steps of the tablet walk (e2e/browser-app/dayWalkTablet.mjs): a student with a new space, on a tablet held sideways, with a finger.
// Kit and rules are those of steps.mjs; what is new here is how a step ENDS. Every step finishes by asking, of the control the NEXT step
// is going to press: is it on the screen, and is it what a finger on its centre would touch (kit.mjs `pressable`)? A control that is
// there but covered, or off the screen, is the kind of problem that stops a person; it is reported by name, and the walk then presses it
// the only way that is left (a script click) so the later steps are still judged.
// An XFAIL names the fix that is on its way; when the fix lands the line turns into a FAIL ("now passes") and is deleted.
import { noteIdOf, pollUntil, pressable, readNote, settledRect, waitStored } from "./kit.mjs";

const step = (name, run) => ({ name, run });
const WAIT = { timeout: 15_000 }; // a bound on a wait for the app, not a pause

const sidebar = (w) => w.page.locator(".obsidian-sidebar");
const topbar = (w) => w.page.locator(".app-topbar");
const dialog = (w) => w.page.locator("dialog[open], [role=dialog]").last();

/** A person scrolls a control into view before pressing it (the page may have scrolled while a panel was open); what is measured is the control as it is once seen. */
const scrollTo = (locator) => locator.first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});

/** Ask whether the control the next step presses can be pressed. `known`: the fix that is on its way, when it cannot be today. */
async function reach(w, locator, what, known = null) {
  await scrollTo(locator);
  const result = await pressable(locator);
  const label = `下一步要按的「${what}」看得到、按得到`;
  if (known) w.report.expectFail(result.ok, label, `${known}（現在：${result.why || "按得到"}）`);
  else w.report.check(result.ok, label, result.why);
  return result.ok;
}

/** Press a control the way a person does; if something covers it, the script presses it so the walk can go on. */
async function use(w, locator) {
  await scrollTo(locator);
  const result = await pressable(locator);
  if (result.ok) await w.press(locator.first());
  else if (result.why === "看不到") throw new Error(`按不到（${result.why}）：${locator}`);
  else await locator.first().evaluate((el) => el.click());
}

const TAG_ADD = (w) => w.page.locator(".prop-tag--add").first();
const SEARCH = (w) => topbar(w).getByRole("button", { name: /指令面板|搜尋/ }).first(); // on a tablet the search box is the magnifier, named 「指令面板」
const GEAR = (w) => topbar(w).locator(".topbar-settings");
const CREATE = (w) => sidebar(w).getByRole("button", { name: "建立", exact: true });
const TAB_ROW_ADD = (w) => w.page.getByRole("button", { name: "新增檢視" }).first();

export const SPACE_NAME = "編譯器課";
export const FIRST_TITLE = "編譯器第一週";
// A line that starts a list is followed by a second Enter, which takes the empty item away and leaves the list (as a person does).
export const TYPED_LINES = ["## 定義", "LL(1) 文法要先算 First 集合", "- 詞法分析", "[ ] 做習題 1", "$$a^2 + b^2 = c^2$$"];
const LEAVES_LIST = (line) => line.startsWith("[ ] "); // the list carries on by itself after "- 詞法分析"; the checkbox item is typed without its dash
export const BODY_WORD = "First 集合";
export const TASK_TEXT = "交編譯器作業";
export const TAG_NAME = "編譯器";

/** 1. A new space, from Settings › 空間與成員 › 新空間. */
export const makesSpace = step("1 建空間（設定 › 空間與成員 › 新空間）", async (w) => {
  const { page, report } = w;
  report.check(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction === "manipulation"), "根元素是 touch-action: manipulation（點按不等 0.2 秒的雙擊判斷）");
  await reach(w, GEAR(w), "設定（齒輪）");
  await use(w, GEAR(w));
  await use(w, dialog(w).getByRole("button", { name: /^空間與成員/ }));
  await use(w, dialog(w).getByRole("button", { name: "新空間" }));
  const field = dialog(w).getByRole("textbox").last();
  await field.waitFor({ state: "visible", ...WAIT });
  report.check(await page.evaluate(() => document.activeElement?.tagName === "INPUT"), "按了「新空間」，游標在名稱欄");
  await field.fill(SPACE_NAME);
  await use(w, dialog(w).getByRole("button", { name: /^建立空間|^建立$/ }));
  await dialog(w).getByText(SPACE_NAME).first().waitFor({ state: "visible", ...WAIT });
  report.check(true, `空間「${SPACE_NAME}」出現在空間清單`);
  await reach(w, dialog(w).getByRole("button", { name: "關閉" }), "關閉設定");
});

/** 2. The first note in the new space: the sidebar shows the empty space; the create panel puts the note there. */
export const firstNoteInNewSpace = step("2 在新空間裡建第一則筆記", async (w) => {
  const { page, report } = w;
  await use(w, dialog(w).getByRole("button", { name: "關閉" }));
  await page.locator("dialog[open]").waitFor({ state: "detached", ...WAIT }).catch(() => {});
  const heading = sidebar(w).getByText(SPACE_NAME).first();
  report.check(await heading.isVisible().catch(() => false), `側欄列出剛建的空白空間「${SPACE_NAME}」，上面有開始第一則的入口`); // fixed by #1842
  await use(w, CREATE(w));
  const panel = page.locator(".create-sheet-popover");
  await panel.waitFor({ state: "visible", ...WAIT });
  await use(w, panel.getByRole("radio", { name: "筆記 · 文字", exact: true }));
  await use(w, panel.getByRole("button", { name: /^放在/ }));
  const picker = page.locator(".ui-popover").last();
  // The space is a heading with its own 「最上層」 row under it (a person scrolls the list to it).
  const row = picker.locator("li[role=presentation]", { hasText: SPACE_NAME }).locator("xpath=following-sibling::li[1]");
  await settledRect(picker); // the picker has been placed
  await row.scrollIntoViewIfNeeded();
  await settledRect(row); // and the list has stopped scrolling
  report.check(await pressable(row, { timeout: 5000 }).then((r) => r.ok), `「放在」的選位置畫面裡，新空間「${SPACE_NAME}」的「最上層」看得到、按得到`);
  await use(w, row);
  const before = noteIdOf(page);
  await use(w, panel.getByRole("button", { name: "建立", exact: true }));
  await page.waitForFunction((b) => { const id = new URL(location.href).searchParams.get("node"); return id && id !== b; }, before, WAIT);
  const placed = await page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}`)).json()).space_id, noteIdOf(page));
  const spaces = await page.evaluate(async () => (await (await fetch("/api/spaces")).json()));
  const landed = (Array.isArray(spaces) ? spaces : spaces.spaces ?? []).find((x) => x.id === placed);
  report.check(!!landed && /編譯器課/.test(JSON.stringify(landed)), `第一則筆記放在「${SPACE_NAME}」`, JSON.stringify(landed ?? placed));
  w.notes.spaceLanded = true;
});

/** 3. Title, a list, a checkbox, a formula — typed with the keyboard that is on the tablet. */
export const typesTheNote = step("3 打標題、清單、勾選框、數學式", async (w) => {
  const { page, report } = w;
  if (!w.notes.spaceLanded) {
    // The note could not be made in the new space today: make it where the create panel puts it by default, so the walk goes on.
    const panel = page.locator(".create-sheet-popover");
    if (!(await panel.isVisible().catch(() => false))) await use(w, CREATE(w));
    await use(w, panel.getByRole("radio", { name: "筆記 · 文字", exact: true }));
    const before = noteIdOf(page);
    await use(w, panel.getByRole("button", { name: "建立", exact: true }));
    await page.waitForFunction((b) => { const id = new URL(location.href).searchParams.get("node"); return id && id !== b; }, before, WAIT);
  }
  const id = noteIdOf(page);
  w.notes.first = { id, title: FIRST_TITLE };
  await page.waitForFunction(() => document.activeElement?.classList.contains("obsidian-title-input"), null, { timeout: 3000 }).then(() => report.check(true, "建立後游標在標題"), () => report.check(false, "建立後游標在標題", "標題沒有拿到焦點"));
  await page.keyboard.type(FIRST_TITLE, { delay: 40 });
  await page.keyboard.press("Enter");
  for (const line of TYPED_LINES) { await page.keyboard.type(line, { delay: 20 }); await page.keyboard.press("Enter"); if (LEAVES_LIST(line)) await page.keyboard.press("Enter"); }
  const saved = await pollUntil(page, () => readNote(page, id), (n) => TYPED_LINES.every((l) => n?.markdown?.includes(l.replace(/^- (\[ \] )?/, ""))), { timeout: 10_000 });
  report.check(TYPED_LINES.every((l) => saved?.markdown?.includes(l.replace(/^- (\[ \] )?/, ""))), "每一行都在文件裡", JSON.stringify(saved?.markdown ?? null));
  report.check(/^- \[ \] /m.test(saved?.markdown ?? ""), "勾選框是 Markdown 的「- [ ]」");
  report.check((saved?.markdown ?? "").includes("$$a^2 + b^2 = c^2$$"), "數學式原樣存著");
  report.check(await page.locator(".katex, .cm-math, [class*=math]").count() > 0, "數學式畫成公式（不是原始碼）");
  await waitStored(page);
  await reach(w, CREATE(w), "建立（＋）");
});

/** 4. A handwriting note from the create panel, one stroke. */
export const handwritingNote = step("4 建手寫筆記並畫一筆", async (w) => {
  const { page, report } = w;
  await use(w, CREATE(w));
  const panel = page.locator(".create-sheet-popover");
  await panel.waitFor({ state: "visible", ...WAIT });
  await use(w, panel.getByRole("radio", { name: "筆記 · 手寫", exact: true }));
  const before = noteIdOf(page);
  await use(w, panel.getByRole("button", { name: "建立", exact: true }));
  await page.waitForFunction((b) => { const id = new URL(location.href).searchParams.get("node"); return id && id !== b; }, before, WAIT);
  w.notes.ink = { id: noteIdOf(page) };
  const surface = page.locator(".page-ink-surface, .pagebook-page").first();
  await surface.waitFor({ state: "visible", ...WAIT });
  const box = await settledRect(surface);
  await page.mouse.move(box.x + 80, box.y + 80);
  await page.mouse.down();
  for (const [dx, dy] of [[160, 110], [240, 90], [320, 130]]) await page.mouse.move(box.x + dx, box.y + dy, { steps: 6 });
  await page.mouse.up();
  const stored = await pollUntil(page, async () => (await readNote(page, w.notes.ink.id)), () => true, { timeout: 1 });
  await waitStored(page);
  const strokes = await pollUntil(page, () => page.evaluate(async (id) => { const r = await fetch(`/api/nodes/${id}/attributes`); const a = r.ok ? await r.json() : []; return a.map((x) => x.value ?? "").join("").match(/"points"/g)?.length ?? 0; }, w.notes.ink.id), (n) => n >= 1, { timeout: 10_000 });
  report.check(strokes >= 1, "畫的那一筆存進筆記", `${strokes} 筆`);
  void stored;
  await reach(w, topbar(w).getByRole("button", { name: "任務", exact: true }), "任務");
});

/** 5. A task, from the tasks page. */
export const addsATask = step("5 加一個任務", async (w) => {
  const { page, report } = w;
  await use(w, topbar(w).getByRole("button", { name: "任務", exact: true }));
  const add = page.getByRole("button", { name: "新增任務", exact: true }).first();
  await reach(w, add, "新增任務");
  await use(w, add);
  const input = page.getByPlaceholder(/明天下午/).first();
  await input.waitFor({ state: "visible", ...WAIT });
  await settledRect(input); // placed; the focus has had its chance
  const focused = await page.waitForFunction(() => document.activeElement?.tagName === "INPUT", null, { timeout: 2000 }).then(() => true, () => false);
  report.check(focused, "按了「新增任務」，游標在任務欄"); // fixed by #1845
  await input.fill(TASK_TEXT);
  await page.keyboard.press("Enter");
  await page.getByText(TASK_TEXT).first().waitFor({ state: "visible", ...WAIT });
  report.check(true, `任務「${TASK_TEXT}」出現在任務頁`);
  // The panel stays open for the next task (it lists what was just added); a person closes it.
  await use(w, page.locator("dialog[open]").getByRole("button", { name: "關閉" }));
  await page.locator("dialog[open]").waitFor({ state: "detached", ...WAIT });
  await reach(w, SEARCH(w), "搜尋");
});

/** 6. The search box finds the note by a word typed into its body. */
export const searchesForIt = step("6 搜尋找到剛寫的字", async (w) => {
  const { page, report } = w;
  await use(w, SEARCH(w));
  await page.waitForFunction(() => document.activeElement?.classList.contains("ui-search__input"), null, WAIT);
  await page.keyboard.type(BODY_WORD, { delay: 30 });
  const hit = page.locator("dialog[open] .palette-item", { hasText: FIRST_TITLE });
  await hit.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  report.check((await hit.count()) > 0, `搜尋「${BODY_WORD}」找到「${FIRST_TITLE}」`);
  await use(w, hit.first());
  await page.waitForFunction((t) => document.querySelector(".obsidian-title-input")?.value === t, FIRST_TITLE, WAIT);
  await reach(w, TAG_ADD(w), "加標籤（＋ 標籤）");
});

/** 7. A tag on the note, typed into the box the tag control opens. */
export const tagsTheNote = step("7 加標籤", async (w) => {
  const { page, report } = w;
  await use(w, TAG_ADD(w));
  const input = page.locator("dialog[open] input, .ui-popover input, [role=combobox]").last();
  await input.waitFor({ state: "visible", ...WAIT });
  await input.fill(TAG_NAME);
  await page.keyboard.press("Enter");
  const chip = page.locator(".note-document, .notes-center-wrap").getByText(TAG_NAME).first();
  await chip.waitFor({ state: "visible", ...WAIT });
  report.check(true, `標籤「${TAG_NAME}」掛在筆記上`);
  await reach(w, TAB_ROW_ADD(w), "新增檢視（＋）");
});

/** 8. A slides tab and its playing. */
export const slidesTabAndPlay = step("8 加簡報分頁並播放", async (w) => {
  const { page, report } = w;
  await use(w, TAB_ROW_ADD(w));
  await use(w, dialog(w).getByText("簡報", { exact: true }).first());
  await page.getByRole("tab", { name: "簡報" }).first().waitFor({ state: "visible", ...WAIT });
  const play = page.getByRole("button", { name: "播放", exact: true }).first();
  await reach(w, play, "播放");
  await use(w, play);
  const layer = page.locator(".presentation-layer");
  const playing = await layer.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  report.check(playing, "按「播放」後進入播放畫面");
  await use(w, page.locator(".presentation-exit")); // the exit button, as a finger leaves it
  await layer.waitFor({ state: "detached", ...WAIT });
  await reach(w, TAB_ROW_ADD(w), "新增檢視（＋）");
});

/** 9. A table tab. */
export const tableTab = step("9 加表格分頁", async (w) => {
  const { page, report } = w;
  await use(w, TAB_ROW_ADD(w));
  await use(w, dialog(w).getByText("表格", { exact: true }).first());
  await page.getByRole("tab", { name: "表格" }).first().waitFor({ state: "visible", ...WAIT });
  report.check(true, "分頁列多了「表格」");
  await use(w, page.getByRole("tab", { name: "內容" }).first()); // the note's history is on its text page, so a person goes back to it
  const history = page.getByRole("button", { name: /打開這篇筆記的歷史/ });
  await settledRect(history.first()); // the text page has finished laying out
  await reach(w, history, "歷史");
});

/** 10. The note's history opens and lists what was done. */
export const opensHistory = step("10 開歷史", async (w) => {
  const { page, report } = w;
  await use(w, page.getByRole("button", { name: /打開這篇筆記的歷史/ }));
  const opened = await page.locator(".note-history, [class*=history]").first().waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
  report.check(opened, "歷史畫面打開");
});
