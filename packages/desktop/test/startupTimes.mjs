#!/usr/bin/env node
// 量打開打包版要多久、花在哪（Linux）。每一輪用一個新的資料夾打開三次：第一次（建資料庫、冷）、再開（冷）、再開（熱）。
// 「冷」＝打開前清掉系統的檔案快取（要 root；做不到會在開頭說，那一欄就只是熱的）。
//   xvfb-run -a node test/startupTimes.mjs --app <AppImage 或 linux-unpacked/onden> [--runs 3]
// 每次打開後正常退出（只請主程序離開，等後端自己關好資料庫），下一次才是「再開」而不是當掉後重開；資料庫沒關好就停下來。
// 單位都是毫秒。時刻（從啟動執行檔起算）：total（視窗換成 App）、backendFirstLine（後端印出第一行）。
// 各段耗時：beforeMain（啟動到主程序第一行程式碼）、backendReady（主程序開始開後端到後端就緒，含換版前備份）、
// migrations（第一個到最後一個資料庫升級檔）。不是自動測試（數字跟機器有關）。
import { execSync, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const app = arg("--app", undefined);
if (!app) throw new Error("--app <執行檔>");
const runs = Number(arg("--runs", "3"));
const exe = resolve(app);

function dropCaches() {
  try {
    execSync("sync && echo 3 > /proc/sys/vm/drop_caches", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** 這個程序群組裡還活著的程序（殭屍不算）。 @param {number} group */
function running(group) {
  return readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      const [state, , pgrp] = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ");
      return state !== "Z" && Number(pgrp) === group && readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("serverEntry");
    } catch {
      return false; // 剛結束
    }
  });
}

/** Postgres 的 pg_control 位移 16 是資料庫狀態；1＝正常關閉。 @param {string} userData */
function assertDatabaseClosed(userData) {
  const state = Buffer.alloc(4);
  const file = openSync(join(userData, "pgdata", "global", "pg_control"), "r");
  try { readSync(file, state, 0, 4, 16); } finally { closeSync(file); }
  if (state.readUInt32LE() !== 1) throw new Error(`資料庫沒有正常關閉（pg_control 狀態 ${state.readUInt32LE()}），下一次打開量到的會是當掉後重開`);
}

/** 開一次，等到視窗換成 App，然後像使用者一樣退出。 @param {string} userData */
async function open(userData) {
  const args = [`--user-data-dir=${userData}`, "--lang=zh-TW", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])];
  const started = Date.now();
  const child = spawn(exe, args, { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LANG: "zh_TW.UTF-8" } });
  /** @type {{ at: number, text: string }[]} */
  const lines = [];
  const closed = new Promise((done) => child.once("close", done));
  let timer;
  await new Promise((done, fail) => {
    let rest = "";
    const read = (chunk) => {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const text of parts) {
        lines.push({ at: Date.now() - started, text });
        if (text.includes("window ready")) done(undefined);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    const lost = () => fail(new Error(`沒有開起來：\n${lines.slice(-15).map((l) => l.text).join("\n")}`));
    child.once("close", lost);
    timer = setTimeout(lost, 300_000);
  }).finally(() => clearTimeout(timer));
  const group = child.pid ?? 0;
  // 只通知主程序（AppImage 的啟動腳本以 exec 換成它，pid 不變）：它走平常的退出，請後端關資料庫。
  child.kill("SIGTERM");
  const deadline = Date.now() + 60_000;
  while ((child.exitCode === null && child.signalCode === null) || running(group).length) {
    if (Date.now() > deadline) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  try { process.kill(-group, "SIGKILL"); } catch { /* 沒有殘留 */ }
  await closed;
  assertDatabaseClosed(userData);

  const line = (pattern) => lines.find((l) => pattern.test(l.text));
  const inside = (pattern) => Number(pattern.exec(line(pattern)?.text ?? "")?.[1]);
  const ready = line(/window ready/);
  const applied = lines.filter((l) => /\[migrate\] applied /.test(l.text));
  return {
    total: ready?.at,
    // 主程序的第一行程式碼之前：解開壓縮檔、載入 Electron。
    beforeMain: (ready?.at ?? NaN) - inside(/window ready (\d+) ms/),
    backendFirstLine: line(/\[desktop\] backend: /)?.at,
    backendReady: inside(/backend ready in (\d+) ms/),
    migrations: applied.length ? applied[applied.length - 1].at - applied[0].at : 0,
  };
}

const cold = dropCaches();
console.log(cold ? "冷啟動：每次打開前清掉檔案快取" : "清不掉檔案快取（要 root）：「冷」的兩列其實是熱的");
for (let run = 1; run <= runs; run++) {
  // 資料夾放在暫存資料夾裡：Onden 寫在它旁邊的紀錄檔（nodeRenewal.mjs）也一起清掉。
  const scratch = mkdtempSync(join(tmpdir(), "onden-startup-"));
  const userData = join(scratch, "data");
  try {
    for (const [label, clear] of [["第一次（冷）", true], ["再開（冷）", true], ["再開（熱）", false]]) {
      if (clear) dropCaches();
      console.log(run, label, JSON.stringify(await open(userData)));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
