// 註腳的懸浮預覽：閱讀畫面（電腦滑鼠停住、手機手指點）、註腳裡的註腳、編輯器裡滑鼠停住。淺色與深色。
import assert from "node:assert/strict";

const MARKDOWN = [
  "擁有者說的話要照抄[^來源]，長一點的出處也一樣[^長]。",
  "短的就小[^短]。",
  "[^來源]: 出自 **2026-12-30** 的討論，公式 $a^2+b^2$，[相關連結](https://example.com/)。",
  "[^長]: 第一段：這條註腳有兩段。\n\n    第二段還引了另一條[^深]。",
  "[^深]: 註腳裡的註腳。",
  "[^短]: 好。",
].join("\n\n");

const box = (page) => page.locator(".link-preview-footnote");
const reading = (page) => page.locator(".note-document .obsidian-preview");
/** 內文裡的第 n 個編號（0 起算），不含文末清單裡的。 */
const number = (page, n) => reading(page).locator(":scope > p sup a").nth(n);

/** 手機手指點、電腦滑鼠停住；然後窗裡看得到字、看不到回到內文的箭頭。 */
async function openPreview(page, link, phone, words) {
  if (phone) await link.tap();
  else await link.hover();
  const opened = box(page).filter({ hasText: words });
  await opened.waitFor();
  assert.ok(!(await opened.innerText()).includes("↩"), "窗裡有回到內文的箭頭");
}

/** Esc（手機是返回）一次收最上面那一個窗。 */
async function close(page) {
  await page.mouse.move(2, 400);
  for (let left = await box(page).count(); left > 0; left--) await page.keyboard.press("Escape");
  await box(page).first().waitFor({ state: "detached" });
}

export default {
  name: "註腳懸浮預覽",
  open: "?view=notes",
  steps: [
    ["打開有註腳的筆記，切到預覽", async (page, { base, phone }) => {
      const id = await page.evaluate(async (markdown) => {
        const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "註腳", markdown }) });
        return (await r.json()).id;
      }, MARKDOWN);
      for (let i = 0; i < 60; i++) {
        const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
        if (!state.unsaved && state.lastSavedAt !== null) break;
        await page.waitForTimeout(400);
      }
      await page.goto(`${base}?view=notes&node=${id}`);
      await page.locator(".note-document .cm-content").waitFor({ timeout: 60_000 });
      if (phone) {
        await page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();
        await page.getByRole("menuitem", { name: "預覽", exact: true }).click();
      } else {
        await page.getByRole("radio", { name: "預覽", exact: true }).filter({ visible: true }).first().click();
      }
      await number(page, 0).waitFor();
    }],
    ["叫出第一條（粗體、公式、連結）", (page, { phone }) => openPreview(page, number(page, 0), phone, "出自")],
    ["換成只有一個字的那條：窗跟著變小", async (page, { phone }) => {
      await close(page);
      await openPreview(page, number(page, 2), phone, "好");
    }],
    ["兩段的那條，再開裡面的註腳", async (page, { phone }) => {
      await close(page);
      await openPreview(page, number(page, 1), phone, "第一段");
      await openPreview(page, box(page).first().locator(":scope > p:not(:first-child) sup a"), phone, "註腳裡的註腳");
    }],
    ["鍵盤焦點停在編號上（手機沒有鍵盤，略過）", async (page, { phone }) => {
      await close(page);
      if (phone) return;
      await page.keyboard.press("Shift"); // 按過鍵，瀏覽器才把接下來的焦點當鍵盤焦點
      await number(page, 0).focus();
      await box(page).filter({ hasText: "出自" }).waitFor();
      await page.keyboard.press("Escape");
      await box(page).first().waitFor({ state: "detached" });
      await number(page, 1).focus();
      await box(page).filter({ hasText: "第一段" }).waitFor();
    }, { still: "手機沒有鍵盤" }],
    ["深色", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
    }],
    ["編輯器裡停在編號上（手機點一下只放游標）", async (page, { phone }) => {
      await close(page);
      await page.emulateMedia({ colorScheme: "light" });
      if (phone) {
        await page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();
        await page.getByRole("menuitem", { name: /^(編輯|原始碼)$/ }).click();
      } else {
        await page.getByRole("radio", { name: /^(編輯|原始碼)$/ }).filter({ visible: true }).first().click();
      }
      const ref = page.locator(".note-document .cm-content").getByText("[^來源]").first();
      await ref.waitFor();
      if (phone) { await ref.tap(); assert.equal(await box(page).count(), 0); return; }
      await ref.hover();
      await box(page).filter({ hasText: "出自" }).waitFor();
    }, { still: "手機點編號只放游標" }],
    ["深色：編輯器裡的窗", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      if (!phone) await box(page).waitFor();
    }],
  ],
};
