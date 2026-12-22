// 設定 › AI: the one line that says who answers for an AI (owner 2026-12-10), against the real server: an answerer program
// says how it runs when it polls (managed: which computer and tool; external: the service it was given), the AI's card
// says it in one line, and the owner can rename the outside service. The line is informational, not a security control.
// Also the screen script of this change: with E2E_SHOTS=<folder> it saves the page on a computer and on a phone
// (taken before any assertion, so the same script also shows the page of a build without the line).
import { test, expect, request as pwRequest, type Browser, type Page } from "@playwright/test";
import { ready, BASE, H } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

/** An AI reached by a connection code, made the way Settings › AI makes one. */
async function aiWithCode(page: Page, name: string): Promise<{ actor_id: string; token: string }> {
  const made = await page.request.post("/api/ai/roles", { ...H, data: { name, connection: { kind: "mcp" } } });
  expect(made.ok(), `POST /api/ai/roles ${made.status()} ${await made.text()}`).toBe(true);
  return await made.json() as { actor_id: string; token: string };
}

/** One poll for questions with this connection code, as the answerer program sends it (its report in the query). */
async function poll(token: string, report: Record<string, string>): Promise<void> {
  const answerer = await pwRequest.newContext({ baseURL: BASE, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { origin: BASE, authorization: `Bearer ${token}` } });
  const query = new URLSearchParams({ wait: "0", ...Object.fromEntries(Object.entries(report).map(([k, v]) => [`answerer_${k}`, v])) });
  const res = await answerer.get(`/api/mcp/sessions/pending?${query}`);
  expect(res.status(), `poll ${await res.text()}`).toBe(200);
  await answerer.dispose();
}

/** Settings › AI the way a person opens it: the gear (computer) or the account sheet (phone), then 「AI」 in its list. */
async function openAiSettings(page: Page): Promise<void> {
  await ready(page);
  // openSettingsFromAvatar reads English names; the screen script's pages are in Traditional Chinese.
  const gear = page.locator(".app-topbar .topbar-settings");
  if (await gear.isVisible()) await gear.click();
  else {
    // A phone reopens on the day's note: back to the list first, where the top bar has the avatar.
    const chip = page.locator(".app-topbar .user-chip").filter({ visible: true }).first();
    if (!(await chip.isVisible())) await page.getByRole("button", { name: /^(Back to notes list|返回筆記列表)$/ }).filter({ visible: true }).first().click();
    await chip.click();
    await page.getByRole("button", { name: /^(Settings|設定)$/ }).filter({ visible: true }).first().click();
  }
  await page.getByRole("dialog").getByRole("button", { name: "AI", exact: true }).first().click();
  await expect(page.locator(".ai-card--ai").first()).toBeVisible();
}

/** The screen script: Settings › AI in Traditional Chinese on a computer and on a phone, saved to E2E_SHOTS, with the
 *  AI cards in view. `then` may open something first (the editor). Taken before any assertion of the test. */
async function shoot(browser: Browser, name: string, then?: (page: Page) => Promise<void>): Promise<void> {
  if (!SHOTS) return;
  for (const [device, viewport] of [["computer", { width: 1280, height: 900 }], ["phone", { width: 393, height: 851 }]] as const) {
    const context = await browser.newContext({ storageState: test.info().project.use.storageState as string, locale: "zh-TW", viewport, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await openAiSettings(page);
    if (then) await then(page);
    else await page.locator(".ai-card--ai").last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${device}.png` });
    await context.close();
  }
}

test("Settings › AI says in one line who answers for each AI, and the owner can rename the outside service", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const imported = await page.request.patch("/api/workspace/modules", { ...H, data: { module: "ai", imported: true } });
  expect(imported.ok(), "turning AI on needs the owner").toBe(true);
  const watched = await aiWithCode(page, `筆電助手 ${stamp}`);
  const outside = await aiWithCode(page, `外部助手 ${stamp}`);
  await poll(watched.token, { mode: "managed", tool: "命令列 AI 工具", host: "筆電" });
  await poll(outside.token, { mode: "external", name: "Muse" });

  await shoot(browser, "settings-ai");
  await openAiSettings(page);
  const card = (name: string) => page.locator(".ai-card--ai", { hasText: name });
  await expect(card(`筆電助手 ${stamp}`).locator("[data-answerer=managed]")).toHaveText("Watched: it can only use Onden's tools (筆電, 命令列 AI 工具)");
  await expect(card(`外部助手 ${stamp}`).locator("[data-answerer=external]"))
    .toHaveText("External AI: Onden can't control what else it can do, and questions and the notes they involve are sent to Muse");

  // The owner's own name for the outside service wins over the reported one.
  await card(`外部助手 ${stamp}`).getByRole("button", { name: `Edit 外部助手 ${stamp}` }).click();
  await page.getByLabel("Name of the outside AI service").fill("我的排程助手");
  await page.getByRole("button", { name: "Save service name" }).click();
  await expect(page.locator("[data-answerer=external]", { hasText: "我的排程助手" }).first()).toBeVisible();
  await shoot(browser, "settings-ai-editor", async (shown) => {
    await shown.locator(".ai-card--ai", { hasText: `外部助手 ${stamp}` }).getByRole("button", { name: /外部助手/ }).click();
    await shown.getByText("外部 AI 服務的名稱").scrollIntoViewIfNeeded();
  });
  const roles = (await (await page.request.get("/api/ai/roles")).json()).roles as Array<{ actor_id: string; external_service_name: string | null }>;
  expect(roles.find((r) => r.actor_id === outside.actor_id)?.external_service_name).toBe("我的排程助手");
});
