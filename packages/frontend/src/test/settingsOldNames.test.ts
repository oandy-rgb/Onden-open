// Every name a settings row or group had before the rows were renamed and regrouped still finds its row, in both
// languages. What a row draws (`show`) is not asked here.
import { describe, expect, it } from "vitest";
import { ZH_TW } from "../lib/i18n.zh-TW";
import { MODULE_SETTINGS } from "../modules";
import { settingMatches } from "../settings/SettingRenderer";
import { SETTINGS, TABS } from "../settings/registry";

const tr = (s: string) => ZH_TW[s] ?? s;
/** [the name in English, in Chinese, the rows it named]. */
const NAMES: ReadonlyArray<readonly [string, string, string]> = [
  ["Account", "帳號", "account.identity"],
  ["Appearance", "外觀", "theme.mode"],
  ["Writing", "書寫", "note.font"],
  ["Language and time", "語言與時間", "language.app"],
  ["Spaces and members", "空間與成員", "spaces.manage"],
  ["AI", "AI", "ai.manage"],
  ["Features", "功能", "modules.library"],
  ["Data and backup", "資料與備份", "data.export"],
  ["About Onden", "關於 Onden", "about.version"],
  ["Backup and export", "備份與匯出", "data.note_conflicts data.full_backup data.full_backup_restore data.device_file data.bring_notes data.join_devices data.my_devices data.export"],
  ["Import", "匯入", "data.import_tag_packs"],
  ["Date and time", "日期與時間", "time.clock daily.day_start"],
  ["Notifications", "通知", "notifications.push"],
  ["When the app opens", "打開 App 時", "home.landing"],
  ["Text", "文字", "note.text_size"],
  ["Page layout", "版面", "note.measure"],
  ["This device", "這台裝置", "data.location data.backup data.backup_restore"],
  ["Theme", "主題", "theme.mode"],
  ["Colours", "顏色", "theme.colors"],
  ["UI size", "介面大小", "theme.ui_size"],
  ["Reduce motion", "減少動態效果", "theme.motion"],
  ["Font", "字體", "note.font"],
  ["Note font", "筆記字體", "note.font"],
  ["Text size", "文字大小", "note.text_size"],
  ["Width", "寬度", "note.measure"],
  ["Side panels", "左右側欄", "appearance.side_panels"],
  ["Navigation bar", "導覽列", "appearance.navigation"],
  ["Editor toolbar", "編輯器工具列", "notes.toolbar"],
  ["Keyboard shortcuts", "鍵盤快捷鍵", "notes.shortcuts"],
  ["Update history", "更新紀錄", "about.history"],
  ["Server address", "伺服器位址", "server.url"],
  ["Saving", "儲存", "account.identity"],
  ["Sign out", "登出", "account.sign_out"],
  ["Preview", "預覽", "appearance.preview notes.preview"],
  ["Where your notes are kept", "筆記存在哪", "data.location"],
  ["Download this device's copy", "下載這台裝置的副本", "data.backup"],
  ["Restore this device's copy", "還原這台裝置的副本", "data.backup_restore"],
  ["Export as Markdown", "匯出成 Markdown", "data.export"],
  ["Import a tag pack", "匯入標籤包", "data.import_tag_packs"],
  ["Full backup", "完整備份", "data.full_backup"],
  ["Include version history", "包含版本歷史", "data.full_backup"],
  ["Restore from a backup", "從備份還原", "data.full_backup_restore"],
  ["Take your notes to another device", "帶到另一台裝置", "data.device_file"],
  ["Bring notes from another device", "從另一台裝置帶過來", "data.bring_notes"],
  ["Join your devices", "加入我的裝置", "data.join_devices"],
  ["My devices", "我的裝置", "data.my_devices"],
  ["Notes with two versions", "有兩個版本的筆記", "data.note_conflicts"],
  ["Language", "語言", "language.app"],
  ["Time zone", "時區", "time.clock"],
  ["Ask me when this device's time zone differs", "裝置時區不同時問我", "time.clock"],
  ["When the day starts", "一天從幾點開始", "daily.day_start"],
  ["Lock-screen reminders", "鎖屏提醒", "notifications.push"],
  ["On launch, open", "啟動時開啟", "home.landing"],
  ["Version", "版本", "about.version"],
  ["Failed background jobs", "失敗的背景工作", "system.failed_jobs"],
];

const found = (query: string) => [...SETTINGS, ...MODULE_SETTINGS]
  .filter((def) => settingMatches(def, query, TABS.find((tab) => tab.id === def.tab)?.label ?? "", tr)).map((def) => def.id);

describe("search finds a row by its old name", () => {
  it.each(NAMES)("%s ／ %s", (en, zh, ids) => {
    for (const query of [en, zh]) expect(found(query), query).toEqual(expect.arrayContaining(ids.split(" ")));
  });

  // The rows a feature brings, under the names their page and group had.
  it.each([
    ["Handwriting", "手寫"], ["Stylus pen", "觸控筆"], ["Finger input", "手指"], ["Turn a held stroke into a shape", "畫完停住，自動修成形狀"],
    ["My stickers", "我的貼紙"], ["Where captures go", "快速記錄放哪裡"], ["Where new day notes go", "新日記放在哪裡"], ["External calendars", "外部行事曆"],
    ["Import a folder", "匯入資料夾"], ["Keep subscriptions in", "訂閱放在"], ["Default save destination", "預設存到"],
    ["RSS subscriptions (OPML)", "RSS 訂閱（OPML）"], ["Notes ready for search by meaning", "已準備好用意思搜尋的筆記"],
    ["Other fonts on this computer", "電腦裡的其他字型"], ["Bigger text in wide windows", "視窗很寬時放大文字"],
  ])("%s ／ %s", (en, zh) => {
    for (const query of [en, zh]) expect(found(query), query).not.toEqual([]);
  });
});
