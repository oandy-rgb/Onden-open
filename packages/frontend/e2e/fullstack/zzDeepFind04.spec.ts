// Feature-audit deepening (2026-10-07): FIND-04 — backlinks / mentions update
// right after a save, removal clears them, clicking hands the caret to the
// link, and the phone shows the same in its 「資訊」 panel.
import { test, expect, type Page } from "@playwright/test";
import { ready, BASE, H } from "./helpers";

// The sentences that link here, at the top of 「有關」 (components/NoteMargin): the right panel on a wide window, the
// 「資訊」 panel on a phone. Unlinked mentions are not among them; they are named in the paragraph below.
const quotes = (page: Page) => page.locator(".info-panel .note-margin-quote").filter({ visible: true });
const backlinkCount = (page: Page) => quotes(page).count();
const unlinkedLine = (page: Page) => page.locator(".info-panel .note-margin-prose", { hasText: "Mentioned without a link by" });

test("FIND-04: backlinks follow saves, removal, caret handoff and phone", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const target = await (await page.request.post("/api/nodes", { ...H, data: { title: `Target${stamp}`, markdown: "target body" } })).json();
  const filler = Array.from({ length: 40 }, (_, i) => `filler line ${i}`).join("\n");
  const src = await (await page.request.post("/api/nodes", { ...H, data: { title: `Source${stamp}`, markdown: `${filler}\nend` } })).json();

  // Two tabs: editor on Source, Target open in a second page to watch its inspector live.
  await ready(page, `/?view=notes&node=${target.id}`);
  await expect(page.locator(".obsidian-title-input")).toHaveValue(`Target${stamp}`);
  expect(await backlinkCount(page), "a note nothing links to has no mention cards").toBe(0);
  const editorPage = await page.context().newPage();
  await ready(editorPage, `/?view=notes&node=${src.id}`);
  await editorPage.locator(".cm-content").click();
  await editorPage.keyboard.press("Control+End");
  await editorPage.keyboard.press("Enter");
  await editorPage.keyboard.insertText(`see [[Target${stamp}]] here`);
  await editorPage.keyboard.press("Control+s");
  // The open Target page shows the new mention live, without a reload (the spec's header; the elapsed time is not a check).
  await expect.poll(() => backlinkCount(page), { timeout: 20_000 }).toBe(1);
  // The card knows where the link is only once the source's text is in the app: wait for its quoted line, then click.
  const quoted = quotes(page).locator(".backlink-card-match").first();
  await expect(quoted).toBeVisible();
  await expect(quoted, "the card quotes the line with the link").toContainText(`Target${stamp}`);

  // Caret handoff: click the backlink → Source opens with the caret on the link, scrolled into view, editor focused.
  // (The link is flashed, not selected — 2026-11-02, MarkdownEditor mount-restore — so there is no DOM selection to read.)
  await quotes(page).filter({ hasText: `Source${stamp}` }).first().locator(".note-margin-sentence").click();
  await expect(page).toHaveURL(new RegExp(src.id));
  const linkLine = page.locator(".cm-line", { hasText: `Target${stamp}` });
  await expect(linkLine).toBeInViewport();
  await expect(page.locator(".cm-content")).toBeFocused();

  // Removal: delete the link in Source → Target's backlink count drops.
  await editorPage.locator(".cm-content").click();
  await editorPage.keyboard.press("Control+a");
  await editorPage.keyboard.insertText("no links any more");
  await editorPage.keyboard.press("Control+s");
  // A final empty editor line is part of the saved text. Compare the exact lines, including that line if present.
  const replacement = (await editorPage.locator(".cm-content .cm-line").allTextContents()).join("\n");
  expect(replacement).toMatch(/^no links any more\n?$/);
  // The removal is saved before Target is looked at again; then its mention card is gone.
  await expect.poll(async () => (await (await page.request.get(`/api/nodes/${src.id}`, H)).json()).markdown, { timeout: 20_000 }).toBe(replacement);
  await ready(page, `/?view=notes&node=${target.id}`);
  await expect(page.locator(".obsidian-title-input")).toHaveValue(`Target${stamp}`);
  await expect.poll(() => backlinkCount(page), { timeout: 20_000 }).toBe(0);

  // Unlinked mention: plain title text is named in 「有關」's paragraph.
  await page.request.patch(`/api/nodes/${src.id}`, { ...H, data: { markdown: `mentions Target${stamp} without brackets` } });
  await ready(page, `/?view=notes&node=${target.id}`);
  // (lib/backlinks.ts findMentionSnippet: the title as plain text at a word boundary, not inside a [[link]].)
  await expect.poll(() => unlinkedLine(page).count(), { timeout: 15_000 }).toBe(1);
  // Same with a title made of words (no digits glued to letters).
  const worded = await (await page.request.post("/api/nodes", { ...H, data: { title: `Quantum Garden ${stamp % 1000}`, markdown: "w" } })).json();
  await page.request.post("/api/nodes", { ...H, data: { title: `Mentioner ${stamp}`, markdown: `I read about Quantum Garden ${stamp % 1000} today` } });
  await ready(page, `/?view=notes&node=${worded.id}`);
  await expect.poll(() => unlinkedLine(page).count(), { timeout: 15_000 }).toBe(1);
  await expect(unlinkedLine(page).getByRole("button", { name: `Mentioner ${stamp}` })).toBeVisible();

  // Phone: Info tab shows backlinks for a linked note.
  await page.request.patch(`/api/nodes/${src.id}`, { ...H, data: { markdown: `again [[Target${stamp}]]` } });
  const phone = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL: BASE });
  const pp = await phone.newPage();
  await ready(pp, `/?view=notes&node=${target.id}`);
  // Under the note's text there is only the list of sub-notes; the header's 「資訊」 opens the same sentences in a bottom panel.
  await expect(pp.locator(".obsidian-title-input")).toHaveValue(`Target${stamp}`);
  expect(await backlinkCount(pp), "nothing of 「有關」 under the note").toBe(0);
  await pp.getByRole("button", { name: "Info", exact: true }).filter({ visible: true }).click();
  const sheet = pp.locator(".note-info-sheet");
  await expect.poll(() => backlinkCount(pp), { timeout: 15_000 }).toBe(1);
  // A phone tap target is at least 44 px and the page does not scroll sideways (frontend/e2e/layout-audit README).
  const box = await quotes(pp).first().locator(".note-margin-sentence").boundingBox();
  expect(box!.height, "the quoted sentence is a 44px tap target").toBeGreaterThanOrEqual(44);
  expect(await pp.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll on the phone").toBeLessThanOrEqual(390);
  await quotes(pp).first().locator(".note-margin-sentence").click();
  await expect(pp).toHaveURL(new RegExp(src.id));
  await expect(sheet, "a followed link leaves the panel").toHaveCount(0);
  await phone.close();
});
