// 主程序被強制關掉之後再打開，寫的字不可以不見（真的 Electron；node --test）。
//   xvfb-run -a node --test test/orphan.mjs     （npm run test:orphan；需要先 `npm run stage`）
// 步驟：寫一則 → 只對主程序 SIGKILL → 再打開、寫一則 → 關掉 → 結束還留著的後端 → 重開，兩則都要在。
// 「還留著的後端」用 /proc 找，所以只在 Linux 跑。
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { _electron as electron } from "playwright-core";
import { CLIENT_PROTOCOL, CLIENT_PROTOCOL_HEADER } from "../../markdown/dist/sharedContract.js";

const main = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "main.mjs");
const account = { name: "孤兒測試", email: "me@onden.local", password: "correct-horse-battery" };

/** 開著這份資料的後端行程（環境變數指到同一個資料夾的 serverEntry.mjs）。 */
function backendsOf(userData) {
  return readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("serverEntry.mjs")
        && readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`ONDEN_DESKTOP_DATA_DIR=${userData}`)
        && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch { return false; }
  }).map(Number);
}

async function until(probe, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (probe()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return probe();
}

async function launch(userData) {
  const args = [main, `--user-data-dir=${userData}`];
  if (process.getuid?.() === 0) args.push("--no-sandbox");
  const app = await electron.launch({ args, timeout: 60_000 });
  const page = await app.firstWindow();
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 120_000 });
  return { app, page };
}

/** 在頁面裡呼叫 App 自己的 API。 */
const api = (page, path, body) => page.evaluate(async ([url, payload, protocol]) => {
  const headers = { "content-type": "application/json", ...protocol };
  const res = await fetch(url, payload ? { method: "POST", headers, body: JSON.stringify(payload) } : undefined);
  if (!res.ok) throw new Error(`${url} → ${res.status} ${await res.text()}`);
  return res.json();
}, [path, body, { [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL) }]);

const write = (page, title) => api(page, "/api/nodes", { title, node_type: "content" });
const found = async (page, title) => (await api(page, `/api/nodes/search?q=${encodeURIComponent(title)}`)).length > 0;

test("主程序被 SIGKILL 後再打開：只有一個後端，之後寫的字還在", { skip: process.platform !== "linux", timeout: 300_000 }, async () => {
  const userData = mkdtempSync(join(tmpdir(), "onden-desktop-orphan-"));
  let running = null;
  try {
    running = await launch(userData);
    await api(running.page, "/api/auth/sign-up/email", account);
    await write(running.page, "砍掉之前寫的");
    const main1 = running.app.process();
    const gone = new Promise((resolve) => main1.once("exit", resolve));
    main1.kill("SIGKILL");
    await gone;

    running = await launch(userData);
    // 砍掉後的登入狀態不一定已寫到磁碟：沒登入就登入。
    await api(running.page, "/api/auth/sign-in/email", account);
    const backends = backendsOf(userData);
    await write(running.page, "再打開之後寫的");
    assert.ok(await found(running.page, "再打開之後寫的"));
    await running.app.close();
    running = null;

    // 舊版留下的後端到這裡才被結束（它結束時會把自己手上的舊資料寫回去）。
    for (const pid of backendsOf(userData)) process.kill(pid, "SIGTERM");
    assert.ok(await until(() => backendsOf(userData).length === 0, 20_000), "後端沒有結束");

    running = await launch(userData);
    await api(running.page, "/api/auth/sign-in/email", account);
    assert.ok(await found(running.page, "再打開之後寫的"), "再打開之後寫的那則不見了");
    assert.ok(await found(running.page, "砍掉之前寫的"), "砍掉之前寫的那則不見了");
    assert.equal(backends.length, 1, `第二次打開時有 ${backends.length} 個後端開著同一份資料`);
  } finally {
    await running?.app.close().catch(() => {});
    for (const pid of backendsOf(userData)) process.kill(pid, "SIGKILL");
    rmSync(userData, { recursive: true, force: true });
    rmSync(`${userData}.node-record.json`, { force: true });
  }
});
