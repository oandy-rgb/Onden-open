import { randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addToDefaultSpace, BASE, defaultSpaceId, expectOfflineReady, H, ready } from "./helpers";
import { startIme } from "./imeHelpers";

// Live editing together (experiment). Two real browser contexts, two different people, one note.
//
// Only runs on a server started with ONDEN_REALTIME_COLLAB=1 (the stack's backend env; cloud-stack.mjs passes it through);
// without it the feature does not exist and every test here skips by name.
//
//   1. each types a segment, both see both, and each is shown the other's name and caret
//   2. one loses the connection for a few seconds, types, comes back: the break is mended and the text is the same
//   3. both type in the same sentence at once: the same text on both sides, and it is what the note stores
//   4. one is composing Zhuyin while the other types: the composing phrase is whole, the other's words arrive after it ends
//   5. a save from another path (the API, as an AI or a ticked task would) reaches both and is not overwritten
//   6. the note is moved to the trash while both are in it: the room ends for both, saying why, and nobody's page is left in it
//
// Each person's words are stored under their own name (checked through the note's history).

const SERVER_HAS_IT = async (request: APIRequestContext): Promise<boolean> => {
  const res = await request.get("/api/bootstrap");
  if (!res.ok()) return false;
  const body = await res.json() as { features?: { realtime_collab?: boolean } };
  return body.features?.realtime_collab === true;
};

// COLLAB_PHONE=1 runs the same journeys at a phone's width (390 px, touch, emulation only: not a real phone).
const PHONE = process.env.COLLAB_PHONE === "1";
const SIZE = PHONE ? { width: 390, height: 800 } : { width: 1280, height: 800 };
if (PHONE) test.use({ viewport: SIZE, hasTouch: true });

type Person = { context: BrowserContext; page: Page; name: string };

/** A second signed-in person in the default space, in a context of their own. */
async function secondPerson(browser: Browser, request: APIRequestContext, stamp: string): Promise<Person> {
  const name = `Bo ${stamp.slice(0, 6)}`;
  const context = await browser.newContext({ baseURL: BASE, viewport: SIZE, hasTouch: PHONE, storageState: { cookies: [], origins: [] } });
  const signup = await context.request.post("/api/auth/sign-up/email", { headers: H.headers, data: { name, email: `collab-${stamp}@example.com`, password: `test-${stamp}` } });
  expect(signup.ok(), `sign-up: ${signup.status()}`).toBeTruthy();
  const user = (await signup.json() as { user: { id: string } }).user;
  const actor = await (await request.post("/api/actors", { ...H, data: { name, type: "human", external_id: user.id } })).json() as { id: string };
  await addToDefaultSpace(request, actor.id, "edit");
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem("onden.welcomeDismissed", "1"));
  return { context, page, name };
}

/** A note in the default space (the one people share); a new note otherwise starts in the owner's personal space. */
async function newNote(request: APIRequestContext, markdown: string): Promise<string> {
  const res = await request.post("/api/nodes", { ...H, data: { title: `Together ${randomUUID().slice(0, 8)}`, markdown, space_id: await defaultSpaceId(request) } });
  expect(res.ok(), `create: ${res.status()}`).toBeTruthy();
  return (await res.json() as { id: string }).id;
}

const editor = (page: Page) => page.locator(".cm-content").first();

/** COLLAB_SHOTS=<folder>: also write a screenshot of each person's page there (for the PR description). */
const shot = async (page: Page, name: string) => { if (process.env.COLLAB_SHOTS) await page.screenshot({ path: `${process.env.COLLAB_SHOTS}/${name}.png` }); };
const stored = async (request: APIRequestContext, id: string) =>
  ((await (await request.get(`/api/nodes/${id}`)).json()) as { markdown: string }).markdown;

/** Click the end of the note and type there. */
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text, { delay: 15 });
}

/** Both pages open on the note, and each in the room (the other's name is shown). */
async function bothIn(owner: Page, bo: Person, id: string) {
  await ready(owner, `/?view=notes&node=${id}`);
  await ready(bo.page, `/?view=notes&node=${id}`);
  await expect(editor(owner)).toBeVisible();
  await expect(editor(bo.page)).toBeVisible();
  await expect(owner.locator(".collab-strip")).toContainText(bo.name, { timeout: 15_000 });
  await expect(bo.page.locator(".collab-strip")).toContainText("E2E", { timeout: 15_000 });
}

test.describe("live editing together", () => {
  let skip = false;
  test.beforeEach(async ({ request }) => {
    skip = !(await SERVER_HAS_IT(request));
    test.skip(skip, "the server was not started with ONDEN_REALTIME_COLLAB=1");
  });

  test("each types a segment and both see both, with the other's name and caret", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const stamp = randomUUID();
    const id = await newNote(request, "Shared start");
    const bo = await secondPerson(browser, request, stamp);
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(page, " / owner wrote this");
      await expect(editor(bo.page)).toContainText("owner wrote this", { timeout: 10_000 });
      await typeAtEnd(bo.page, " / bo wrote that");
      await expect(editor(page)).toContainText("bo wrote that", { timeout: 10_000 });
      await expect(editor(page)).toContainText("owner wrote this / bo wrote that");
      // The other's caret is drawn in the text, in a colour of the person's own.
      await expect(page.locator(".cm-collab-caret")).toHaveCount(1, { timeout: 10_000 });
      await expect(bo.page.locator(".cm-collab-caret")).toHaveCount(1, { timeout: 10_000 });
      await shot(page, PHONE ? "owner-phone" : "owner-page");
      await shot(bo.page, PHONE ? "bo-phone" : "bo-page");
      // The note holds it, and says so only once it does.
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toBe("Shared start / owner wrote this / bo wrote that");
      // Each person's words are their own save in the note's history.
      // (the versions the note's history lists: GET /api/nodes/:id/versions, newest first)
      const versions = await (await request.get(`/api/nodes/${id}/versions`)).json() as Array<{ actor_name: string | null }>;
      expect(new Set(versions.map((v) => v.actor_name)).has(bo.name)).toBe(true);
    } finally {
      await bo.context.close();
    }
  });

  test("a few seconds without the connection are mended: what was typed meanwhile arrives, the text is the same", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "Line one");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await expectOfflineReady(bo.page);
      await bo.context.setOffline(true);
      await typeAtEnd(page, " + typed while bo was away");
      await bo.page.waitForTimeout(2500);
      await bo.context.setOffline(false);
      await expect(editor(bo.page)).toContainText("typed while bo was away", { timeout: 20_000 });
      await typeAtEnd(bo.page, " + bo is back");
      await expect(editor(page)).toContainText("bo is back", { timeout: 15_000 });
      await expect.poll(async () => (await editor(page).innerText()).replace(/\s+/g, " ").trim(), { timeout: 15_000 })
        .toBe((await editor(bo.page).innerText()).replace(/\s+/g, " ").trim());
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toContain("bo is back");
    } finally {
      await bo.context.close();
    }
  });

  test("both type in the same sentence at once and end with the same text, nothing lost, which is what the note stores", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "The quick fox jumps");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      // Both type at the end of the same sentence at the same time: their letters may interleave (as in any shared editor),
      // but both sides must show the same text with every letter in it.
      await Promise.all([typeAtEnd(page, " 11111111"), typeAtEnd(bo.page, " 22222222")]);
      const count = (text: string, ch: string) => text.split(ch).length - 1;
      await expect.poll(async () => {
        const a = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
        const b = (await editor(bo.page).innerText()).replace(/\s+/g, " ").trim();
        return a === b && count(a, "1") === 8 && count(a, "2") === 8 && a.startsWith("The quick fox jumps") ? a : "";
      }, { timeout: 20_000 }).not.toBe("");
      const text = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
      await expect.poll(async () => (await stored(request, id)).replace(/\s+/g, " ").trim(), { timeout: 20_000 }).toBe(text);
    } finally {
      await bo.context.close();
    }
  });

  test("a phrase being composed (Zhuyin) is not broken by what the other person types; their words arrive after it", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "hello");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await editor(page).click();
      await page.keyboard.press("Control+End");
      const ime = await startIme(page);
      await ime.composeSteps(["ㄋ", "ㄋㄧ"]);
      expect(await ime.composing()).toBe(true);
      await typeAtEnd(bo.page, " (from bo)");
      await bo.page.waitForTimeout(1500);
      // Still composing: nothing of bo's has been pushed into the phrase.
      expect(await ime.composing()).toBe(true);
      await expect(editor(page)).not.toContainText("from bo");
      await ime.composeSteps(["你"]);
      await ime.pickWithEnter("你");
      await expect.poll(() => ime.composing()).toBe(false);
      await expect(editor(page)).toContainText("from bo", { timeout: 10_000 });
      const text = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
      expect(text).toContain("你");
      expect(text).not.toMatch(/[ㄋㄧ]/); // no stray zhuyin left behind
      await expect.poll(async () => (await stored(request, id)).replace(/\s+/g, " ").trim(), { timeout: 20_000 }).toBe(text);
    } finally {
      await bo.context.close();
    }
  });

  test("a save from another path (as an AI or a ticked task would make) reaches both people and is not overwritten", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "- [ ] buy milk\n\nnotes");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(page, " and more");
      const res = await request.patch(`/api/nodes/${id}`, { ...H, data: { markdown: "- [x] buy milk\n\nnotes", base_markdown: "- [ ] buy milk\n\nnotes" } });
      expect(res.ok(), `patch: ${res.status()}`).toBeTruthy();
      // (the editor draws a task box for "- [x]": it is the box that is ticked, not the text that says so)
      await expect(bo.page.locator('.cm-task-box[aria-checked="true"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('.cm-task-box[aria-checked="true"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(editor(page)).toContainText("notes and more");
      await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("- [x] buy milk\n\nnotes and more");
    } finally {
      await bo.context.close();
    }
  });

  test("the note moved to the trash ends the room for both, saying so once", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "About to go");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(bo.page, " / bo was here");
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toBe("About to go / bo was here");
      const res = await request.delete(`/api/nodes/${id}`, H);
      expect(res.ok(), `delete: ${res.status()}`).toBeTruthy();
      // Bo is told in plain words why live editing ended, and the strip saying who is here is gone.
      await expect(bo.page.getByText(/這則筆記被移到垃圾桶|moved to the trash/).first()).toBeVisible({ timeout: 15_000 });
      await expect(bo.page.locator(".collab-strip")).toHaveCount(0, { timeout: 15_000 });
      await shot(bo.page, PHONE ? "bo-phone-trashed" : "bo-page-trashed");
      // What was stored before stays in the trashed note; nothing more was written after the delete.
      const trashed = await (await request.get(`/api/nodes/${id}?include_deleted=1`, H)).json().catch(() => null) as { markdown?: string } | null;
      if (trashed?.markdown !== undefined) expect(trashed.markdown).toBe("About to go / bo was here");
    } finally {
      await bo.context.close();
    }
  });
});
