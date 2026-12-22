// node e2e/browser-app/captureOpening.mjs [--dir dist-browser] [screenshot.png]
// Reopen from the local copy. Hold the worker until the user dismisses the
// real opening notice so a fast machine cannot skip the overlap check.
import assert from "node:assert/strict";
import { launch, openApp, startSite, VIEWPORTS, waitSaved } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";

const vp = VIEWPORTS.find((v) => v.id === "pixel5");
const gate = Promise.withResolvers();
let reopening = false;
const [, , first, second, third] = process.argv;
const [dir, screenshot] = first === "--dir" ? [second, third] : [first, second];
const site = await startSite(dir, {
  async handle(_request, _response, path) {
    if (reopening && path.endsWith("/worker.js")) await gate.promise;
  },
});
const browser = await launch();
try {
  const { page, errors } = await openApp(browser, site, vp);
  page.setDefaultTimeout(15000);
  await page.goto(site.base + "?view=notes&node=" + IDS.long);
  await page.locator('.cm-content[contenteditable="true"]').first().waitFor();
  await waitSaved(page);
  // waitSaved covers the browser backend. Early opening also needs the page's
  // independently persisted copy, which is written after the editor appears.
  const deadline = Date.now() + 15_000;
  while (!await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("onden-storage");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction("sqlite").objectStore("sqlite").count();
        request.onsuccess = () => resolve(request.result > 0);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  })) {
    assert.ok(Date.now() < deadline, "the local copy must be saved before reopening");
    await page.waitForTimeout(200);
  }
  reopening = true;
  await page.reload();
  await page.locator('.toast--info[aria-busy="true"]').waitFor();
  await page.getByRole("button", { name: "捕捉", exact: true }).tap();
  const dialog = page.locator(".quick-capture-overlay");
  const notice = dialog.locator('.toast--info[aria-busy="true"]');
  await notice.waitFor();
  const input = dialog.locator("textarea");
  await input.fill("快記草稿");
  const stack = await dialog.locator(".toast-stack").boundingBox();
  const card = await dialog.locator(".ui-sheet").boundingBox();
  console.log(await notice.innerText(), { stack, card });
  if (screenshot) await page.screenshot({ path: screenshot });
  assert.ok(stack.y >= 0 && stack.y + stack.height <= card.y, "the opening notice must fit above the sheet");
  await notice.locator(".toast-dismiss").tap();
  await notice.waitFor({ state: "detached" });
  assert.equal(await input.inputValue(), "快記草稿");
  gate.resolve();
  await page.locator('.cm-content[contenteditable="true"]').first().waitFor();
  assert.equal(await input.inputValue(), "快記草稿");
  assert.deepEqual(errors, []);
} finally {
  gate.resolve();
  await browser.close();
  site.close();
}
