#!/usr/bin/env node
// 新裝的桌面版「先四處看看，再加入我的裝置」（真的 Electron、真的前端、真的建立帳號畫面）：
//   建帳號 → 點過上方每一個分頁、設定裡每一頁 → 資料庫仍在等另一台的筆記（GET /api/snapshot/readiness：ready 且 waiting）
//   → 設定 › 資料與備份 › 加入我的裝置（本機的中心，後端原始碼）→ 中心那邊確認六位數 → 拿取筆記 → 這台有中心的筆記。
// 業主 2026-12-14 的回報：新的桌機看過「設定 › 關於 Onden」，按「下一步」就被拒（join_not_empty，kind person_writes）：
// 那一頁把「這次更新」記成已讀，是這個人的第一筆寫入。後端的兩程序測試（peerJoinTwoProcess）只重播前端第一次開啟會送的請求，
// 前端別處的寫入它看不到；這裡跑的是前端本身。
//   node test/firstOpenThenJoin.mjs                  測 `electron .`（先 `npm run stage`）
//   node test/firstOpenThenJoin.mjs --app <執行檔>    測打包後的版本（release/linux-unpacked/onden）
//   --headed                                          開一個看得到的視窗（預設用 Chromium 的 headless ozone，不需要螢幕或 xvfb）
// 不在預設整套裡（要 Electron 與建置好的前端，約兩分鐘）。中心是後端的 server.ts（tsx 跑原始碼，記憶體裡的 PGlite）。
import { _electron as electron } from "playwright-core";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Verify both default builds without inheriting an explicit switch from the shell.
delete process.env.ONDEN_PEER_TRANSPORT;
const here = dirname(fileURLToPath(import.meta.url));
const main = join(here, "..", "src", "main.mjs");
const backendDir = resolve(here, "../../backend");
const userData = mkdtempSync(join(tmpdir(), "onden-desktop-firstopen-"));
const appFlag = process.argv.indexOf("--app");
const packagedExecutable = appFlag > 0 ? process.argv[appFlag + 1] : undefined;
const headed = process.argv.includes("--headed");
const PASSWORD = "a long password for the owner";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ""}`);
};

const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** 一個人在中心上的瀏覽器：記著登入的 cookie。 */
function centreBrowser(base) {
  const cookies = new Map();
  return async (path, { method = "GET", body, headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(path.startsWith("/api/auth/") ? { origin: base } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair.indexOf("="); cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
}

async function startCentre() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const log = [];
  const proc = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: backendDir,
    env: {
      ...process.env, VITEST: "", VITEST_WORKER_ID: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn",
      NODE_ENV: "development", PORT: String(port), ONDEN_LISTEN_HOST: "127.0.0.1", ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "memory://",
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"),
      BETTER_AUTH_URL: base, CORS_ORIGIN: base, ONDEN_SIGNUP: "first-only",
    },
  });
  proc.stdout.on("data", (d) => log.push(String(d)));
  proc.stderr.on("data", (d) => log.push(String(d)));
  const end = Date.now() + 300_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`中心結束了（${proc.exitCode}）\n${log.join("").slice(-3000)}`);
    if (Date.now() > end) throw new Error(`中心沒有回應\n${log.join("").slice(-3000)}`);
    if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  return { base, proc };
}

let centre = null;
let app = null;
try {
  // ── 中心：業主的伺服器，有一則筆記 ──
  centre = await startCentre();
  const onCentre = centreBrowser(centre.base);
  const signed = await onCentre("/api/auth/sign-up/email", { method: "POST", body: { email: "owner@centre.test", password: PASSWORD, name: "Owner" } });
  check("中心建好業主的帳號", signed.status === 200, signed.text);
  await onCentre("/api/bootstrap");
  const title = `中心的筆記 ${Date.now()}`;
  const made = await onCentre("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n內文` } });
  const noteId = made.json?.id ?? made.json?.node?.id;
  check("中心有一則筆記", made.status < 300 && typeof noteId === "string", made.text);

  // ── 這台：新裝的桌面版，用 App 自己的建立帳號畫面 ──
  const args = [...(packagedExecutable ? [] : [main]), `--user-data-dir=${userData}`, "--lang=zh-TW", ...(headed ? [] : ["--ozone-platform=headless"])];
  if (process.getuid?.() === 0) args.push("--no-sandbox");
  app = await electron.launch({ ...(packagedExecutable ? { executablePath: packagedExecutable } : {}), args, env: { ...process.env, LANG: "zh_TW.UTF-8", ELECTRON_ENABLE_LOGGING: "0" }, timeout: 120_000 });
  const page = await app.firstWindow();
  // headless 的視窗很小（手機版面）；桌機的視窗是桌面版面
  if (!headed) await page.setViewportSize({ width: 1280, height: 800 });
  const writes = [];
  page.on("request", (r) => { if (r.method() !== "GET" && r.url().includes("/api/")) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 180_000 });
  await page.locator("input[type=email]").waitFor({ timeout: 120_000 });
  await page.getByRole("button", { name: /沒有帳號|註冊/ }).click();
  await page.getByPlaceholder("名稱").fill("桌機");
  await page.getByPlaceholder("電子郵件").fill("me@onden.local");
  await page.getByPlaceholder("密碼").fill("correct-horse-battery");
  await page.getByRole("button", { name: "建立帳號", exact: true }).click();
  await page.locator("input[type=email]").waitFor({ state: "detached", timeout: 30_000 });
  await page.locator(".app-topbar nav").first().waitFor({ timeout: 30_000 });

  /** 這台的資料庫是不是還在等另一台的筆記；不是的話，帶上它的理由與目前為止頁面送出的寫入。 */
  const stillWaiting = async () => {
    const answer = await page.evaluate(async () => (await fetch("/api/snapshot/readiness")).json());
    return { ok: answer.ready === true && answer.waiting === true, detail: `${JSON.stringify(answer)}; 頁面送出：${writes.join(", ")}` };
  };
  await page.waitForTimeout(3000); // 第一次開啟的事（今天的筆記、這次更新）有機會先做完
  const first = await stillWaiting();
  check("建好帳號、第一次開啟之後，資料庫仍在等另一台的筆記", first.ok, first.detail);

  // 上方每一個分頁
  const views = page.locator(".app-topbar nav button");
  for (let i = 0; i < await views.count(); i++) {
    const name = (await views.nth(i).innerText()).trim();
    await views.nth(i).click();
    await page.waitForTimeout(1500);
    await page.keyboard.press("Escape");
    const after = await stillWaiting();
    check(`看過「${name}」之後仍在等`, after.ok, after.detail);
  }

  // 設定裡每一頁（關於 Onden 那一頁曾把「這次更新」記成已讀）
  await page.getByRole("button", { name: "設定", exact: true }).first().click();
  const tabs = page.locator(".settings-nav-item[data-tab]");
  await tabs.first().waitFor({ timeout: 15_000 });
  const tabIds = await tabs.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-tab")));
  for (const id of tabIds) {
    await page.locator(`.settings-nav-item[data-tab="${id}"]`).click();
    await page.waitForTimeout(1500);
    const after = await stillWaiting();
    check(`看過設定的「${id}」之後仍在等`, after.ok, after.detail);
  }

  // ── 加入我的裝置：下一步 → 中心確認六位數 → 拿取筆記 ──
  await page.locator('.settings-nav-item[data-tab="data"]').click();
  await page.locator('[data-setting-id="data.join_devices"] button').first().click(); // the row opens onto its sentences and its button
  await page.getByRole("button", { name: "加入我的裝置…" }).click();
  await page.getByLabel("伺服器網址").fill(centre.base);
  await page.getByLabel(/這台電腦的名字/).fill("桌機");
  await page.getByRole("button", { name: "下一步" }).click();
  await page.locator(".join-devices-code").waitFor({ timeout: 30_000 }).catch(() => undefined);
  const shown = await page.evaluate(async () => (await fetch("/api/peer/hub")).json());
  check("按「下一步」之後顯示 QR 碼與六位數", shown.state === "pairing", `${JSON.stringify(shown)}; 畫面：${await page.locator(".join-devices").innerText().catch(() => "")}`);
  if (shown.state === "pairing") {
    const requestId = new URL(shown.qr).searchParams.get("pair");
    const ticket = await onCentre("/api/fresh-proof", { method: "POST", body: { purpose: "admit_node", evidence: { kind: "password", password: PASSWORD } } });
    const confirmed = await onCentre(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.code }, headers: { "x-onden-fresh-proof": ticket.json?.ticket ?? "" } });
    check("中心（業主的手機）確認了這台", confirmed.status === 200, confirmed.text);
    await page.getByRole("button", { name: "拿取筆記" }).click({ timeout: 30_000 });
    await page.getByText("完成：這台電腦已有伺服器的筆記", { exact: false }).waitFor({ timeout: 120_000 });
    const here = await page.evaluate(async (id) => { const r = await fetch(`/api/nodes/${id}`); return { status: r.status, title: r.ok ? (await r.json()).title : null }; }, noteId);
    check("加入之後，這台有中心的筆記", here.status === 200 && here.title === title, JSON.stringify(here));
  }
} catch (error) {
  check("沒有丟出例外", false, String(error?.message ?? error).split("\n").slice(0, 3).join(" "));
} finally {
  await app?.close().catch(() => {});
  centre?.proc.kill("SIGTERM");
  rmSync(userData, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} 項失敗` : "\n全部通過");
process.exit(failed.length ? 1 : 0);
