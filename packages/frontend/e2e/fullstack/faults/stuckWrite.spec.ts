// A failing write holds its place. Once another note waits behind it, eight quick
// 500 responses must expose manual recovery within a minute. Leave both queued
// and verify both edits survive a restart when the server accepts writes again.
import { test, expect } from "@playwright/test";
import { FAULTS_TAG, expectColdConvergence, expectServerHas, openNote, seedNote, serverMarkdown, skipUnlessRequested, typeInNote, uniqueToken } from "./faultKit";
import { selectNodeByTitle } from "../helpers";

test.beforeEach(skipUnlessRequested);

test("4: one write failing with 500 must not trap the others", { tag: FAULTS_TAG }, async ({ page }) => {
  test.setTimeout(120_000);
  const stuckText = uniqueToken("stuck");
  const otherText = uniqueToken("other");
  const stuckId = await seedNote(page);
  const otherId = await seedNote(page);
  const otherTitle = (await (await page.request.get(`/api/nodes/${otherId}`)).json()).title as string;

  const attempts: string[] = [];
  await page.route(`**/api/nodes/${stuckId}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    // (recorded typing carries no Idempotency-Key: the server knows it by the record's writer, resent or not)
    const { typing } = JSON.parse(route.request().postData() ?? "{}") as { typing?: { writer: string } };
    attempts.push(await route.request().headerValue("Idempotency-Key") ?? typing?.writer ?? "");
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
  });

  await openNote(page, stuckId);
  await typeInNote(page, "end", ` ${stuckText}`);
  // Switching notes saves the open draft first (the stuck one) and then edits the other.
  await selectNodeByTitle(page, otherTitle);
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await typeInNote(page, "end", ` ${otherText}`);

  await page.locator(".user-chip").click();
  const recovery = page.locator(".account-dialog .sync-trouble").getByRole("button", { name: /^(Move to recovery|移到復原區)$/ });
  await expect(recovery).toBeVisible({ timeout: 60_000 });
  expect(attempts.length).toBeGreaterThanOrEqual(8);
  expect(attempts[0]).toBeTruthy();
  expect(new Set(attempts).size).toBe(1);
  expect(await serverMarkdown(page, otherId)).not.toContain(otherText);
  await page.keyboard.press("Escape");

  // Reload to resume the queue immediately. The cold probe closes this page and
  // checks the server before opening the editor, so wait for both saves first.
  await page.unroute(`**/api/nodes/${stuckId}`);
  await page.reload();
  await expectServerHas(page, stuckId, [stuckText]);
  await expectServerHas(page, otherId, [otherText]);
  await expectColdConvergence(page.context(), stuckId, [stuckText]);
});
