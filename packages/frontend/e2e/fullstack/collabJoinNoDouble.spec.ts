import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { addToDefaultSpace, BASE, defaultSpaceId, H, ready, switchNoteView } from "./helpers";

// Live editing together (experiment; skipped on a server without ONDEN_REALTIME_COLLAB=1). One person types lines without
// stopping; another comes to edit, leaves at once (the preview), comes back while the room is slow to answer and writes
// between two of the lines the note has not stored yet. Every line is in the note once.

const editor = (page: Page) => page.locator(".cm-content").first();

test("leaving a shared note at once and typing between lines it has not stored yet does not double them", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const bootstrap = await (await request.get("/api/bootstrap")).json() as { features?: { realtime_collab?: boolean } };
  test.skip(bootstrap.features?.realtime_collab !== true, "the server was not started with ONDEN_REALTIME_COLLAB=1");
  const stamp = randomUUID();
  const context = await browser.newContext({ baseURL: BASE, storageState: { cookies: [], origins: [] } });
  try {
    const signup = await context.request.post("/api/auth/sign-up/email", { headers: H.headers, data: { name: "Bo", email: `twice-${stamp}@example.com`, password: `test-${stamp}` } });
    const user = (await signup.json() as { user: { id: string } }).user;
    const actor = await (await request.post("/api/actors", { ...H, data: { name: `Bo ${stamp.slice(0, 6)}`, type: "human", external_id: user.id } })).json() as { id: string };
    await addToDefaultSpace(request, actor.id, "edit");
    const bo = await context.newPage();
    await bo.addInitScript(() => localStorage.setItem("onden.welcomeDismissed", "1"));
    const res = await request.post("/api/nodes", { ...H, data: { title: `Twice ${stamp.slice(0, 8)}`, markdown: "start", space_id: await defaultSpaceId(request) } });
    const id = (await res.json() as { id: string }).id;
    const stored = async () => ((await (await request.get(`/api/nodes/${id}`)).json()) as { markdown: string }).markdown;

    await ready(bo, `/?view=notes&node=${id}`);
    await ready(page, `/?view=notes&node=${id}`);
    await switchNoteView(page, "preview");
    await bo.waitForTimeout(1000);
    await editor(bo).click();
    await bo.keyboard.press("Control+End");
    let going = true;
    const typing = (async () => {
      for (let n = 1; going; n++) { await bo.keyboard.type(`\nb-${n};`, { delay: 5 }); await bo.waitForTimeout(250); }
    })();
    // right after a store, so that what A takes next stays out of the note for a few seconds
    await expect.poll(stored, { timeout: 15_000, intervals: [50] }).toContain("b-1;");
    const have = (await stored()).split("\n").length;
    await bo.waitForTimeout(500);
    await switchNoteView(page, "edit");
    await expect.poll(() => editor(page).locator(".cm-line").count(), { intervals: [30] }).toBeGreaterThan(have);
    await switchNoteView(page, "preview");
    await page.route("**/api/collab/**/join", async (route) => { await new Promise((r) => setTimeout(r, 800)); await route.continue(); });
    await switchNoteView(page, "edit");
    await editor(page).locator(".cm-line").nth(have).click();
    await page.keyboard.press("End");
    await page.keyboard.type("\nfrom-a;", { delay: 10 });
    await page.waitForTimeout(4000);
    going = false;
    await typing;
    const typed = (await editor(bo).innerText()).split("\n").filter((line) => /^b-\d+;$/.test(line)).length;
    await expect.poll(async () => (await stored()).split("\n").filter((line) => /^b-\d+;$/.test(line)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(typed);
    const lines = (await stored()).split("\n");
    expect(lines.filter((line, i) => lines.indexOf(line) !== i), lines.join(" ")).toEqual([]);
    expect(lines).toContain("from-a;");
  } finally {
    await context.close();
  }
});
