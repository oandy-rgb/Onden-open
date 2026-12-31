// Two people, two browser profiles, one note, against the real server.
// The right panel's field boxes follow the other person's value without losing what is being typed, and a person
// whose write access is taken away mid-sentence sees the stored note again instead of their refused words.
import { test, expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { addToDefaultSpace, defaultSpaceId, expectNoPending, expectOffline, expectOfflineReady, expectOnline, expectPending, ready, BASE, H } from "./helpers";

async function secondPerson(browser: Browser, owner: APIRequestContext, stamp: string) {
  const context = await browser.newContext({ baseURL: BASE, storageState: { cookies: [], origins: [] } });
  const signup = await context.request.post("/api/auth/sign-up/email", { headers: H.headers, data: { name: `Mia ${stamp}`, email: `mia-${stamp}@example.com`, password: `test-${stamp}` } });
  const user = (await signup.json() as { user: { id: string } }).user;
  const actor = await (await owner.post("/api/actors", { ...H, data: { name: `Mia ${stamp}`, type: "human", external_id: user.id } })).json() as { id: string };
  await addToDefaultSpace(owner, actor.id, "edit");
  const page = await context.newPage();
  await page.addInitScript(() => { localStorage.setItem("onden.welcomeDismissed", "1"); localStorage.setItem("onden.locale", "en"); });
  return { context, page, actorId: actor.id };
}

async function openTagsPanel(page: Page) {
  const panel = page.locator(".info-panel");
  if (!(await panel.isVisible().catch(() => false))) await page.getByRole("button", { name: "Info", exact: true }).click();
  await panel.getByRole("tab", { name: "Related" }).click();
  return panel.getByRole("textbox", { name: "author" });
}

async function setUp(page: Page, browser: Browser) {
  const stamp = `${Date.now()}`;
  await page.addInitScript(() => localStorage.setItem("onden.locale", "en"));
  const owner = page.request;
  const tag = await (await owner.post("/api/tags", { ...H, data: { name: `paper-${stamp}` } })).json() as { id: string };
  expect((await owner.patch(`/api/tags/${tag.id}/schema`, { ...H, data: { fields: [{ name: "author", type: "text" }] } })).ok()).toBe(true);
  const note = await (await owner.post("/api/nodes", { ...H, data: { title: `Fields ${stamp}`, markdown: "shared body", space_id: await defaultSpaceId(owner) } })).json() as { id: string };
  expect((await owner.put(`/api/nodes/${note.id}/tags/${tag.id}`, { ...H, data: {} })).ok()).toBe(true);
  const mia = await secondPerson(browser, owner, stamp);
  const url = `/?view=notes&node=${note.id}`;
  await ready(page, url);
  await ready(mia.page, url);
  const authorOnServer = async () => ((await (await owner.get(`/api/nodes/${note.id}/attributes`)).json()) as Array<{ key: string; value: string }>).find((row) => row.key === "author")?.value;
  return { note, mia, authorOnServer };
}

test("the tag panel follows another person's field value", async ({ page, browser }) => {
  const { mia, authorOnServer } = await setUp(page, browser);
  try {
    const olives = await openTagsPanel(page);
    const mias = await openTagsPanel(mia.page);
    await expect(mias).toHaveValue("");
    await olives.fill("Olive wrote this");
    await olives.press("Enter");
    await expect.poll(authorOnServer).toBe("Olive wrote this");
    await expect(mias).toHaveValue("Olive wrote this", { timeout: 20_000 });
  } finally { await mia.context.close(); }
});

test("a value that arrives while typing keeps the typed text, and replacing it is recorded as a conflict", async ({ page, browser }) => {
  const { note, mia, authorOnServer } = await setUp(page, browser);
  try {
    const olives = await openTagsPanel(page);
    const mias = await openTagsPanel(mia.page);
    await mias.click();
    await mias.pressSequentially("Mia adds");
    await page.waitForTimeout(1500); // Olive's value is clearly later than the start of Mia's typing
    await olives.fill("Olive wrote this");
    await olives.press("Enter");
    await expect(mia.page.locator(".featured-fields")).toContainText("Olive wrote this", { timeout: 20_000 });
    await expect(mias).toHaveValue("Mia adds");
    await mias.press("Enter");
    await expect.poll(authorOnServer).toBe("Mia adds");
    await expect.poll(async () => {
      const found = await (await page.request.get(`/api/events?event_type=ATTRIBUTE_CONFLICT&target_id=${note.id}`)).json() as unknown;
      return (Array.isArray(found) ? found : (found as { events: unknown[] }).events).length;
    }).toBe(1);
    await expect(olives).toHaveValue("Mia adds", { timeout: 20_000 });
  } finally { await mia.context.close(); }
});

test("write access taken away with unsaved words: the page shows the stored note and its later changes", async ({ page, browser }) => {
  const { note, mia } = await setUp(page, browser);
  try {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let sent = () => {};
    const sending = new Promise<void>((resolve) => { sent = resolve; });
    await mia.page.route(`**/api/nodes/${note.id}`, async (route) => {
      if (route.request().method() === "PATCH") { sent(); await held; }
      await route.continue();
    });
    const miaText = mia.page.locator(".cm-content");
    await expect(miaText).toContainText("shared body");
    await miaText.click();
    await mia.page.keyboard.press("Control+End");
    await mia.page.keyboard.type(" UNSENT");
    await sending;
    await addToDefaultSpace(page.request, mia.actorId, "view");
    release();
    await expect(miaText).not.toContainText("UNSENT", { timeout: 20_000 });
    const patched = await page.request.patch(`/api/nodes/${note.id}`, { ...H, data: { markdown: "shared body, Olive went on" } });
    expect(patched.ok()).toBe(true);
    await expect(miaText).toContainText("Olive went on", { timeout: 30_000 });
    await expect(mia.page.getByRole("button", { name: "Retry saving" })).toHaveCount(0);
  } finally { await mia.context.close(); }
});

test("write access taken away while offline words are queued: after reconnecting the page shows the stored note", async ({ page, browser }) => {
  const { note, mia } = await setUp(page, browser);
  try {
    const miaText = mia.page.locator(".cm-content");
    await expect(miaText).toContainText("shared body");
    await expectOnline(mia.page);
    await expectNoPending(mia.page);
    await expectOfflineReady(mia.page);
    await mia.context.setOffline(true);
    await mia.page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(mia.page);
    await miaText.click();
    await mia.page.keyboard.press("Control+End");
    await mia.page.keyboard.type(" UNSENT");
    await expectPending(mia.page, { timeout: 10_000 });
    await addToDefaultSpace(page.request, mia.actorId, "view");
    await mia.context.setOffline(false);
    await mia.page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(miaText).not.toContainText("UNSENT", { timeout: 30_000 });
    const patched = await page.request.patch(`/api/nodes/${note.id}`, { ...H, data: { markdown: "shared body, Olive went on" } });
    expect(patched.ok()).toBe(true);
    await expect(miaText).toContainText("Olive went on", { timeout: 30_000 });
    await expect(mia.page.getByRole("button", { name: "Retry saving" })).toHaveCount(0);
  } finally { await mia.context.close(); }
});

test("write access taken away before the save leaves: the page still goes back to the stored note", async ({ page, browser }) => {
  const { note, mia } = await setUp(page, browser);
  try {
    const miaText = mia.page.locator(".cm-content");
    await expect(miaText).toContainText("shared body");
    await miaText.click();
    await mia.page.keyboard.press("Control+End");
    await mia.page.keyboard.type(" UNSENT");
    await addToDefaultSpace(page.request, mia.actorId, "view");
    await expect(miaText).not.toContainText("UNSENT", { timeout: 20_000 });
    await expect(miaText).toContainText("shared body");
    expect(((await (await page.request.get(`/api/nodes/${note.id}`)).json()) as { markdown: string }).markdown).toBe("shared body");
  } finally { await mia.context.close(); }
});

test("an offline field value that is refused gives way to the server's, also after a reload", async ({ page, browser }) => {
  const { note, mia, authorOnServer } = await setUp(page, browser);
  try {
    expect((await page.request.put(`/api/nodes/${note.id}/attributes/author`, { ...H, data: { value: "old" } })).ok()).toBe(true);
    const mias = await openTagsPanel(mia.page);
    await expect(mias).toHaveValue("old", { timeout: 20_000 });
    await expectOnline(mia.page);
    await expectNoPending(mia.page);
    await expectOfflineReady(mia.page);
    await mia.context.setOffline(true);
    await mia.page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expectOffline(mia.page);
    await mias.fill("mia queued");
    await mias.press("Enter");
    await expectPending(mia.page, { timeout: 10_000 });
    await addToDefaultSpace(page.request, mia.actorId, "view");
    await mia.context.setOffline(false);
    await mia.page.evaluate(() => window.dispatchEvent(new Event("online")));
    const fields = mia.page.locator(".featured-fields");
    await expect(fields).toContainText("old", { timeout: 30_000 });
    await expect(mia.page.locator(".info-panel")).not.toContainText("mia queued");
    await mia.page.reload();
    await expect(fields).toContainText("old", { timeout: 30_000 });
    await expect(fields).not.toContainText("mia queued");
    expect(await authorOnServer()).toBe("old");
  } finally { await mia.context.close(); }
});
