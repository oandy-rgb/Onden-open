// 「改回連著伺服器」：加入過伺服器的瀏覽器版，在設定的「這台裝置」那一列。瀏覽器版的建置沒有伺服器可加入，所以這裡把頁面問的
// /api/peer/* 換成固定的回答（畫面要怎麼長由它決定），清除也讓它失敗，所以不清任何東西。
// 中間有一步是伺服器從備份還原過。走到「清不掉」，再看重新打開後、這台已經從伺服器移出時，以及伺服器只是不認得這台時的同步那一行。
// 等待的字要改前改後兩種建置都對得上。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

const standIn = (page, { refusal = null } = {}) => page.evaluate((refusal) => {
  const real = window.fetch.bind(window);
  const sync = refusal
    ? { standing: "stopped", lastSyncAt: new Date().toISOString(), refusal, nextTryAt: null, stuckOn: null, unsent: 1, waitUntil: null }
    : { standing: "synced", lastSyncAt: new Date().toISOString(), refusal: null, nextTryAt: null, stuckOn: null, unsent: 0, waitUntil: null };
  const joined = { state: "joined", hubUrl: "https://onden.example.ts.net", sync };
  const say = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  let checks = 0;
  window.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
    if (path === "/api/peer/hub") return say(joined);
    if (path !== "/api/peer/hub/let-go") return real(input, init);
    const body = String(init?.body ?? "");
    if (body.includes("not the password")) return say({ error: "fresh_proof_wrong_password" }, 409);
    if (body.includes("password")) return say({ state: "removed" });
    // the first check finds changes not sent, the second that the server was restored, the next one nothing left
    const answers = [{ state: "left", left: { unsent: 3, versions: 0, attachments: 1, differing: 0 } }, { state: "refused", code: "peer_hub_restored" }];
    return say(answers[checks++] ?? { state: "ready" });
  };
  // the browser refuses the erase: the worker is never asked, and the page is told it failed
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.t !== "reset") return send.call(this, message, ...rest);
    this.dispatchEvent(new MessageEvent("message", { data: { t: "done", id: message.id, failed: true } }));
    return undefined;
  };
}, refusal);

const openData = async (page, { phone }) => {
  if (phone) await openSettings(page);
  else await page.locator(".app-topbar .topbar-settings").click();
  await page.getByRole("dialog").getByRole("button", { name: "資料與備份" }).first().click();
  await page.getByRole("button", { name: "立即同步" }).or(page.getByText("伺服器：https://onden.example.ts.net")).first().scrollIntoViewIfNeeded();
};

const reopenWith = async (page, ctx, refusal) => {
  await page.reload();
  await page.locator(ctx.phone ? ".mobile-bottom-nav" : ".app-topbar").first().waitFor();
  await standIn(page, { refusal });
  await openData(page, ctx);
  await page.getByText("這裡寫的不會送過去。", { exact: false }).first().waitFor();
};

export default {
  name: "改回連著伺服器",
  open: "?view=notes",
  steps: [
    ["打開設定的「資料與備份」", async (page, ctx) => {
      await standIn(page);
      await openData(page, ctx);
    }],
    ["按「改回連著伺服器」：還有沒送出的", (page) => page.getByRole("button", { name: "改回連著伺服器…" }).click()],
    ["重新確認：伺服器還原過", async (page) => {
      await page.getByRole("button", { name: "重新確認" }).click();
      await page.getByRole("dialog", { name: "改回連著伺服器" }).getByText(/從備份還原/).waitFor();
    }],
    ["重新確認：可以清了", (page) => page.getByRole("button", { name: "重新確認" }).click()],
    ["打錯密碼", async (page) => {
      await page.getByLabel("你在伺服器的密碼").fill("not the password");
      await page.getByRole("button", { name: "清掉這台的那份" }).click();
      await page.getByRole("alert").waitFor();
    }],
    ["打對密碼，瀏覽器不讓清：清不掉", async (page) => {
      await page.getByLabel("你在伺服器的密碼").fill("the password");
      await page.getByRole("button", { name: "清掉這台的那份" }).click();
      await page.getByRole("button", { name: "重新打開" }).waitFor();
    }],
    ["重新打開後：這台已經從伺服器移出", async (page, ctx) => {
      await reopenWith(page, ctx, "peer_revoked");
    }],
    ["伺服器只是不認得這台", async (page, ctx) => {
      await reopenWith(page, ctx, "unauthorized");
    }],
  ],
};
