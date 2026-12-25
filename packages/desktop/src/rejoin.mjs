// 重新加入前清空這台（docs/architecture/proposals/own-node-transport-2026-11-22.md 第 3.5 節 N9、第 3.6 節路乙）。不依賴 Electron：後端子程序的入口
// serverEntry.mjs 在載入後端（打開 PGlite）之前呼叫 clearForRejoinIfAsked。
//
// 誰要求：業主在「我的裝置」按「這台重新加入」，後端（packages/backend/src/services/peerRejoin.ts leaveForRejoin）先把這台的筆記清單寫到
// <userData>/rejoin/，最後寫 rejoin-asked.json（REJOIN_ASKED，兩邊同一個名字）。畫面接著請外殼重新開啟 Onden；頁面可能擋下而使用者選
// 「留下」，所以視窗真的關掉外殼才把它改名成 rejoin-requested.json（REJOIN_MARKER），留下就刪掉（settleRejoin）。只有改名後的檔會清這台。
// 這裡做什麼：整個 pgdata 原封不動搬進 backups/before-rejoin-<時間>/（同一個磁碟上改名，不複製），再建一個空的 pgdata。空的資料庫第一次寫入時
// 取新的節點編號（migration 213），所以不會撞到被移除的那個編號；之後照第一次加入的步驟配對、加入。搬走的那份記成一份備份（meta.json 的 kind
// "rejoin"），選單的「還原」列得出來，自動清理不刪它（safeUpdate.mjs pruneBackups 只清換版與還原前的備份）。
//
// 中途被關掉：步驟的順序讓每一刻重開都接得下去，而且資料永遠在某一個地方——
//   1. 建 backups/before-rejoin-<時間>/（還沒有 meta.json：listBackups 不列，pruneBackups 也不刪，因為它不是 .partial）
//   2. pgdata 改名搬進去
//   3. 寫 meta.json（這時才算一份備份）
//   4. 建空的 pgdata
//   5. 刪掉 rejoin-requested.json
// 重開時標記還在：找到沒有 meta.json 的 before-rejoin-* 資料夾就從那一步接著做；pgdata 還在原處（停在 1 之後）就照常搬。
// 停在 3 或 4 之後（這一次的備份已記下、標記還在）：meta.json 的 request 是標記內容的摘要，對得上就表示這一次已經搬過，只做 4、5；
// 不再搬一次——那會把空的（或不存在的）pgdata 記成第二份「重新加入前」的備份，業主選到它就還原出空的資料庫。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileDurable } from "./safeUpdate.mjs";

/** 後端寫的要求（packages/backend/src/services/peerRejoin.ts REJOIN_ASKED）。 */
export const REJOIN_ASKED = "rejoin-asked.json";
/** 使用者離開了、下次開啟要清空這台的標記。 */
export const REJOIN_MARKER = "rejoin-requested.json";
const PREFIX = "before-rejoin-";

/** @param {Date} date */
const timeStamp = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/**
 * 外殼問完之後：leave＝視窗關了，記下要清空；否則把要求丟掉。沒有要求什麼都不做。
 * @param {import("./dataLayout.mjs").DataLayout} layout @param {boolean} leave
 */
export function settleRejoin(layout, leave) {
  const asked = join(layout.root, REJOIN_ASKED);
  if (!existsSync(asked)) return;
  if (leave) renameSync(asked, join(layout.root, REJOIN_MARKER));
  else rmSync(asked, { force: true });
}

/**
 * 有標記就清空這台：pgdata 搬進 backups/、換一個空的（見檔頭）。沒有標記什麼都不做，回 null。
 * @param {import("./dataLayout.mjs").DataLayout} layout
 * @param {{ now?: Date }} [options]
 * @returns {{ backup: string } | null} 搬去的備份資料夾名稱
 */
export function clearForRejoinIfAsked(layout, { now = new Date() } = {}) {
  const marker = join(layout.root, REJOIN_MARKER);
  if (!existsSync(marker)) return null;
  const request = createHash("sha256").update(readFileSync(marker)).digest("hex");
  mkdirSync(layout.backups, { recursive: true, mode: 0o700 });
  const ours = readdirSync(layout.backups).filter((n) => n.startsWith(PREFIX));
  // 這一次的備份已經記下（停在第 3 或第 4 步之後）：只做完剩下的步驟
  const recorded = ours.find((n) => requestOf(join(layout.backups, n)) === request);
  if (recorded) return finish(layout, marker, recorded);
  // 上次做到一半的那一份（沒有 meta.json）：接著做，不另開一份
  const unfinished = ours.find((n) => !existsSync(join(layout.backups, n, "meta.json")));
  let name = unfinished;
  if (!name) {
    name = `${PREFIX}${timeStamp(now)}`;
    for (let n = 2; existsSync(join(layout.backups, name)); n++) name = `${PREFIX}${timeStamp(now)}-${n}`;
    mkdirSync(join(layout.backups, name), { mode: 0o700 });
  }
  const dir = join(layout.backups, name);
  if (!existsSync(join(dir, "pgdata")) && existsSync(layout.pgdata)) renameSync(layout.pgdata, join(dir, "pgdata"));
  writeFileDurable(join(dir, "meta.json"), JSON.stringify({ kind: "rejoin", from: "", to: "", createdAt: now.toISOString(), items: ["pgdata"], request }, null, 2));
  return finish(layout, marker, name);
}

/** 第 4、5 步：建空的 pgdata（已經有就不動）、刪標記。 @param {import("./dataLayout.mjs").DataLayout} layout @param {string} marker @param {string} name */
function finish(layout, marker, name) {
  mkdirSync(layout.pgdata, { recursive: true, mode: 0o700 });
  rmSync(marker, { force: true });
  return { backup: name };
}

/** 一份「重新加入前」備份是哪一次要求留下的（meta.json 的 request）；沒有記錄或讀不到回 null。 @param {string} dir */
function requestOf(dir) {
  try { return JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")).request ?? null; } catch { return null; }
}
