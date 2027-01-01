import { Blocks, Bot, CalendarDays, Home, History, Info, Keyboard, Languages, NotebookPen, PanelBottom, PanelTop, Palette, Shield, Sticker, UserRound, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getApiBase, markdownExportUrl, setApiBase, reloadPage, pageOrigin } from "../lib/api";
import { confirmDialog } from "../components/ConfirmDialog";
import {
  getStoragePref,
  getStoredDirHandle,
  isFileSystemAccessSupported,
} from "../lib/fileSystemStorage";
import { chooseLocalBackupFolder, switchToBrowserStorage } from "../lib/localBackup";
import { getLaunchPreference } from "../lib/launchPreference";
import { PREFS, setPref } from "../lib/prefs";
import { localPlace, thisPlace, useLocalOnlyStatus } from "../lib/localOnlyStatus";
import { useStorageStepOwed, writeErrors, useServerCopy } from "../lib/data";
import { devicesRow, joinRow } from "./deviceRows";
import { installTagPack } from "../lib/tagPackInstall";
import { BUILT_IN_SETTINGS, MODULES } from "../modules";
import { moduleDeclaration } from "../modules/manifests";
import { getLocalePref, setLocalePref, t, useT, type LocalePref } from "../lib/i18n";
import { DEVICE_COPY_SECTION, isOnThisDevice } from "./SettingRenderer";
import SpacesAndMembers from "./spacesAndMembers";
import AiSettings, { StartElsewhereSettings } from "./ai";
import ModulesSetting from "./ModulesSetting";
import TimeSetting, { DayStartSetting } from "./TimeSetting";
import ShortcutsSetting from "./ShortcutsSetting";
import NavigationSetting from "./NavigationSetting";
import ToolbarSetting from "./ToolbarSetting";
import { lazyWithReload } from "../lib/lazyWithReload";
import AccountSetting, { SignOutSetting } from "./AccountSetting";
import { hostCan, hostKind } from "../lib/hostCapabilities";
import { canListInstalledFonts } from "../lib/localFonts";
import AboutVersion from "./AboutVersion";
import AppearancePreview from "./AppearancePreview";
import NotePreview from "./NotePreview";
import PushRemindersSetting from "./PushRemindersSetting";
import { FullBackupDownload, FullBackupRestore } from "./FullBackupSetting";
import { storageFailure, useDeviceCopy } from "./deviceCopy";
import { DataRow } from "./DataRow";
import { BRING_NOTES, DEVICE_DOWNLOAD, DEVICE_FILE, DEVICE_RESTORE, FULL_BACKUP, JOIN, MARKDOWN_EXPORT, PAGE_COPY_DOWNLOAD, RESTORE_BACKUP, STORAGE, TAG_PACKS } from "./dataSentences";
import SystemStatusSetting from "./SystemStatusSetting";
import WhatsNewSetting from "./WhatsNewSetting";
import type { ListSectionId, SettingContext, SettingDef, TabSpec } from "../lib/settingsTypes";
import { Button, FieldError, FileInput, Link, buttonClass } from "../components/ui";
import { APPEARANCE_SETTINGS } from "./appearance";
import { SIDE_PANELS } from "./sidePanels";

// ─── Tabs ────────────────────────────────────────────────────────────────────

// The settings list, the same on desktop and phone: one row per tab that has a
// `listSection`, in the blocks of LIST_SECTIONS. A tab with a `parent` is not a
// row: it is a long tool that opens as its own step from one row (`type: "page"`)
// of the parent. A feature's own settings are not rows either: they sit on that
// feature's page, opened from the 功能 tab.
export const TABS: TabSpec[] = [
  // Who is signed in, whether saving works, which server (and signing out).
  { id: "account",    label: "Account",    icon: <UserRound size={16} />, listSection: "profile" },
  // The app itself: theme, colours, interface size, motion, side columns, the navigation bar.
  { id: "appearance", label: "Appearance", icon: <Palette size={16} />, listSection: "look" },
  // How note text looks and how things are put in: quick capture, the pen, the editor's toolbar, shortcuts.
  { id: "notes",      label: "Writing",    icon: <NotebookPen size={16} />, listSection: "look" },
  // Language, the workspace's days, and reminders sent to this device.
  { id: "language",   label: "Language and time", icon: <Languages size={16} />, listSection: "look" },
  // Who can see which notes (docs/architecture/spaces.md).
  { id: "spaces",     label: "Spaces and members", icon: <Users size={16} />, listSection: "workspace" },
  // The owner's AI: connections (API keys, connection codes) and the AIs that use them. Visible even while the
  // AI feature is off: it is where it is turned on. Everyone else has only their own settings here (「在外部 App 開始」).
  { id: "ai",         label: "AI",         icon: <Bot size={16} />, listSection: "workspace" },
  // The feature list: what this workspace has on, and each feature's own page
  // (docs/architecture/module-library.md).
  { id: "modules",    label: "Features",   icon: <Blocks size={16} />, listSection: "workspace" },
  // Export, import and backup: the standing home for getting data in and out
  // (Standard Notes "Backups" / Capacities "Full Export" pattern).
  { id: "data",       label: "Data and backup", icon: <Shield size={16} />, listSection: "data" },
  // The version with the newest update, the owner's failed background jobs.
  { id: "about",      label: "About Onden", icon: <Info size={16} />, listSection: "data" },

  // What sits directly in the navigation bar (「釘到導覽列」, lib/navLayout), kept with the
  // account, and what the app opens on (this device's).
  { id: "navigation", label: "Navigation bar", icon: <PanelBottom size={16} />, parent: "appearance" },
  { id: "toolbar",    label: "Editor toolbar", icon: <PanelTop size={16} />, parent: "notes" },
  { id: "stickers",   label: "My stickers", icon: <Sticker size={16} />, parent: "notes" },
  { id: "shortcuts",  label: "Keyboard shortcuts", icon: <Keyboard size={16} />, parent: "notes", desktopOnly: true },
  { id: "whatsnew",   label: "Update history", icon: <History size={16} />, parent: "about" },
];

/** The list's blocks in order. They have no names on screen. */
export const LIST_SECTIONS: ReadonlyArray<{ id: ListSectionId }> = [
  { id: "profile" }, { id: "look" }, { id: "workspace" }, { id: "data" },
];

/** The list both layouts draw: `tabs` grouped into LIST_SECTIONS, empty
 *  blocks left out. */
export function settingsSections(tabs: readonly TabSpec[]): Array<{ id: ListSectionId; rows: TabSpec[] }> {
  return LIST_SECTIONS
    .map(({ id }) => ({ id, rows: tabs.filter((tab) => tab.listSection === id) }))
    .filter((section) => section.rows.length > 0);
}

// ─── Custom widgets (multi-state flows that don't fit a single SettingDef) ──

function StorageLocationWidget({ ctx }: { ctx: SettingContext }) {
  const storagePref = getStoragePref();
  const [dirName, setDirName] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const tr = useT();
  // A build that keeps the notes only in this browser (the trial) has no server copy to fall back on: say so, online or not.
  const localOnly = useLocalOnlyStatus();
  const server = useServerCopy();
  const keptHere = !ctx.online || localOnly !== null || !server;
  // The last write to the folder failed (or it could not be opened): its copy is not current, so never say it is saved there.
  const folderBehind = useStorageStepOwed("folderCopy") && storagePref === "fs-access";

  useEffect(() => {
    if (storagePref === "fs-access") {
      getStoredDirHandle().then((h) => setDirName(h?.name ?? null)).catch(() => setDirName(null));
    }
  }, [storagePref]);

  async function switchToFolder() {
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    setError(null);
    try {
      if (await chooseLocalBackupFolder()) reloadPage();
    } catch (error) {
      setError(storageFailure(error, "Could not change the storage location. The previous location is still in use. Try again."));
    } finally { busy.current = false; setSwitching(false); }
  }
  async function switchToOpfs() {
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    setError(null);
    try {
      if (!(await confirmDialog(tr("Keep the current data in this browser? The old folder copy will remain available."), { confirmLabel: tr("Switch"), cancelLabel: tr("Cancel") }))) return;
      await switchToBrowserStorage();
      reloadPage();
    } catch (error) {
      setError(storageFailure(error, "Could not change the storage location. The previous location is still in use. Try again."));
    } finally { busy.current = false; setSwitching(false); }
  }

  // Seeing *where* the data lives is the strongest ownership cue (Standard
  // Notes / Obsidian show the on-disk location); surface it plainly. Online,
  // the notes live on the server and this device holds a copy for offline use.
  const where = storagePref === "fs-access" && dirName ? `📁 ${dirName}` : localPlace() === "app" ? tr("This app") : tr("This browser");
  return (
    <DataRow
      opens
      title={tr("Where your notes are kept")}
      hint={keptHere ? tr("On this device: {where}", { where }) : tr("On the server. This device's copy: {where}", { where })}
      note={!keptHere
        ? tr(STORAGE.serverCopy)
        : folderBehind
          ? null
          : storagePref === "fs-access"
          ? tr(STORAGE.folderCopy)
          : tr(STORAGE.browserOnly, { place: thisPlace() })}
      alert={folderBehind && <FieldError>{tr("The copy in this folder couldn't be updated, so it may be missing recent changes. The folder may have been moved, be full, or no longer allow writing. Your notes on this device are fine; choose the folder again or keep them in the browser.")}</FieldError>}
      action={isFileSystemAccessSupported() && (storagePref !== "fs-access" ? (
        <Button variant="secondary" onClick={switchToFolder} disabled={switching}>
          {switching ? tr("Saving…") : tr("Keep a copy in a folder…")}
        </Button>
      ) : (
        <>
          <Button variant="secondary" onClick={switchToFolder} disabled={switching}>
            {switching ? tr("Saving…") : tr("Change folder…")}
          </Button>
          <Button variant="secondary" onClick={switchToOpfs} disabled={switching}>
            {tr("Switch to browser")}
          </Button>
        </>
      ))}
    >
      {error && <FieldError>{error}</FieldError>}
    </DataRow>
  );
}

function SqliteBackupWidget(_: { ctx: SettingContext }) {
  const { operation, exportError: error, notice, handleExport } = useDeviceCopy();
  const tr = useT();
  // In the browser version the notes are the backend's in this page, and this copy is only the page's cache of them (no restore below).
  const copy = hostKind() === "server" ? DEVICE_DOWNLOAD : PAGE_COPY_DOWNLOAD;
  return (
    <DataRow
      opens
      title={tr("Download this device's copy")}
      hint={tr(copy.holds)}
      note={tr(hostKind() === "server" && !hostCan("serverCopy") ? DEVICE_DOWNLOAD.leavesOutNoServer : copy.leavesOut)}
      action={<Button variant="secondary" onClick={handleExport} disabled={operation !== null}>
        {operation === "export" ? tr("Preparing…") : tr("Download")}
      </Button>}
    >
      {error && <FieldError>{error}</FieldError>}
      {notice && <p className="settings-hint settings-storage-notice" role="status">{notice}</p>}
    </DataRow>
  );
}

/** Replaces this device's copy: the page's last row, in red (see `danger`). */
function SqliteRestoreWidget(_: { ctx: SettingContext }) {
  const { operation, importError: error, handleImport } = useDeviceCopy();
  const fileRef = useRef<HTMLInputElement>(null);
  const tr = useT();
  return (
    <>
      <DataRow
        opens
        title={tr("Restore this device's copy")}
        hint={tr(DEVICE_RESTORE.replaces)}
        action={<Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={operation !== null}>
          {operation === "import" ? tr("Importing…") : tr("Choose file…")}
        </Button>}
      >
        {error && <FieldError>{error}</FieldError>}
      </DataRow>
      <FileInput ref={fileRef} accept=".sqlite3,.sqlite,.db" className="settings-file-input--hidden" onChange={handleImport} aria-label={tr("This device's copy file")} />
    </>
  );
}

// A zip of human-readable Markdown + media + YAML frontmatter (the portable,
// leave-any-time format), from the existing /api/export/markdown.zip endpoint.
function MarkdownExportWidget(_: { ctx: SettingContext }) {
  const tr = useT();
  return (
    <DataRow
      opens
      title={tr("Export as Markdown")}
      hint={tr(MARKDOWN_EXPORT.for)}
      action={<Link className={buttonClass("secondary")} href={markdownExportUrl()} download="onden-export.zip">{tr("Export")}</Link>}
    />
  );
}

// The TagPack import escape hatch (per-tag EXPORT lives on the tag node's schema
// lens; the starter templates are picked when creating a tag). installTagPack is the one install operation (also the welcome card and
// 「＋ 新增標籤」): POST /api/tags/import enforces the install-time policy gate
// server-side, and the modules a pack declares are imported with it.
type TagPackResult = { label: string; ok: boolean; message: string };

function TagPacksWidget({ ctx }: { ctx: SettingContext }) {
  const [results, setResults] = useState<TagPackResult[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function installPack(body: string, label: string): Promise<boolean> {
    try {
      const res = await installTagPack(body, ctx.online);
      // Contract #10: a pack declaring modules this build doesn't ship still
      // imports fine (the tag is an ordinary schema tag) — note it quietly.
      const moduleNote = res.missing_modules?.length
        ? " " + t("(this pack's functions need the {modules} module(s), not installed in this build — imported as a plain schema tag)", { modules: res.missing_modules.join(", ") })
        : "";
      setResults((prev) => [
        { label, ok: true, message: (res.name ? t("installed as #{name}", { name: res.name }) : t("installed")) + moduleNote },
        ...prev,
      ]);
      return true;
    } catch (e) {
      setResults((prev) => [
        { label, ok: false, message: writeErrors.message(e) },
        ...prev,
      ]);
      return false;
    }
  }

  async function importFiles(files: FileList) {
    const arr = Array.from(files).filter(
      (f) => f.name.endsWith(".tagpack.json") || f.name.endsWith(".json"),
    );
    if (arr.length === 0) {
      setResults((prev) => [{ label: t("(none)"), ok: false, message: t("No tag pack files selected") }, ...prev]);
      return;
    }
    setBusy(true);
    let anyOk = false;
    for (const file of arr) {
      if (await installPack(await file.text(), file.name)) anyOk = true;
    }
    setBusy(false);
    if (anyOk) ctx.onImportDone();
  }

  return (
    <DataRow
      opens
      className="settings-tagpacks"
      title={t("Import a tag pack")}
      hint={t(TAG_PACKS.from)}
      action={<Button variant="secondary" className="settings-tagpack-import" onClick={() => fileRef.current?.click()} disabled={busy || !ctx.online}>
        {busy ? t("Installing…") : t("Choose file…")}
      </Button>}
    >
      <FileInput
        ref={fileRef}
        accept=".json,.tagpack.json,application/json"
        multiple
        aria-label={t("Tag pack file")}
        className="settings-file-input--hidden"
        onChange={(e) => { if (e.target.files) void importFiles(e.target.files); e.target.value = ""; }}
      />
      {results.length > 0 && (
        <div className="settings-import-result-list settings-tagpack-results">
          {results.map((r, i) => (
            <span key={i} className={r.ok ? "" : "settings-import-warning"}>
              {r.ok ? "✅" : "⚠"} {t(r.label)} — {r.message}
            </span>
          ))}
        </div>
      )}
    </DataRow>
  );
}

// Re-exported so existing importers keep one door (settings/appearance.ts owns them).
export { applyPersistedSettings, applyThemeMode } from "./appearance";

// ─── The registry ───────────────────────────────────────────────────────────

// A feature's own settings (e.g. RSS's save destination) sit on its page
// under the 功能 tab (settings/ModuleSettingsPage), not here.
export const SETTINGS: SettingDef[] = [
  // ── Account ──
  {
    id: "account.identity",
    tab: "account",
    label: "",
    keywords: ["account", "email", "name", "sync", "saved", "connection", "online", "offline", "backend status", "帳號", "名字", "同步", "連線", "離線", "saving", "儲存"],
    type: "custom",
    component: AccountSetting,
  },
  {
    id: "server.url",
    tab: "account",
    label: "Server address",
    show: () => hostCan("changeServer"),
    description: "Leave empty to use this site's own server.",
    keywords: ["server", "URL", "backend", "self-hosted", "伺服器", "網址", "自架", "連線"],
    type: "text",
    onThisDevice: true,
    default: "",
    // Empty means this site's own server, so that is what the empty field shows.
    placeholder: pageOrigin(),
    get: () => getApiBase(),
    set: (v) => { /* committed on action — see below */ void v; },
    action: {
      label: "Save",
      // The same checked setApiBase as ServerSetup: a server that is not
      // Onden is refused (the message shows under the field) and nothing is
      // saved; a changed server reloads onto its own local store and queue.
      run: async (v, ctx) => {
        const result = await setApiBase(v);
        if (!result.ok) return result.error;
        ctx.onConnect();
        ctx.onClose();
      },
    },
  },
  {
    id: "account.sign_out",
    tab: "account",
    label: "",
    keywords: ["sign out", "log out", "logout", "登出"],
    // Not in the local edition: nothing to sign out of, so a search for 登出 finds no empty row (lib/hostCapabilities.ts).
    show: () => hostCan("accounts"),
    danger: true,
    type: "custom",
    component: SignOutSetting,
  },

  // ── Appearance, Notes ──
  // The page's one preview comes first; the controls follow (settings/appearance.ts).
  { id: "appearance.preview", onThisDevice: true, tab: "appearance", label: "", keywords: ["preview", "預覽"], type: "custom", component: AppearancePreview, frame: "preview" },
  { id: "notes.preview", onThisDevice: true, tab: "notes", label: "", keywords: ["preview", "預覽"], type: "custom", component: NotePreview, frame: "preview" },
  ...APPEARANCE_SETTINGS,
  SIDE_PANELS,
  { id: "notes.toolbar", tab: "notes", label: "Editor toolbar", keywords: ["工具列", "格式列"], type: "page", page: "toolbar" },
  { id: "notes.shortcuts", tab: "notes", label: "Keyboard shortcuts", keywords: ["快捷鍵", "按鍵"], desktopOnly: true, type: "page", page: "shortcuts" },
  {
    // Which buttons the editor's toolbars show, and in what order. The paragraph toolbar's
    // 「編輯工具列…」 opens this row.
    id: "toolbar.layout",
    tab: "toolbar",
    label: "",
    keywords: ["toolbar", "format bar", "selection", "button", "more", "工具列", "格式列", "選取", "按鈕", "更多", "排序", "變成子筆記", "加標籤", "這段", "follows your account", "keyboard", "writing", "selected text", "every device", "not lost", "跟著帳號同步", "鍵盤", "寫字", "選取文字", "每台裝置", "不會消失"],
    frame: "own",
    type: "custom",
    component: ToolbarSetting,
  },
  // ── Navigation bar ──
  {
    id: "navigation.layout",
    tab: "navigation",
    label: "",
    keywords: ["navigation", "nav", "pin", "tab bar", "sidebar", "導覽列", "釘選", "釘到導覽列", "底部", "排序"],
    frame: "own",
    type: "custom",
    component: NavigationSetting,
  },

  // ── Keyboard shortcuts ──
  {
    id: "shortcuts.keys",
    onThisDevice: true,
    tab: "shortcuts",
    label: "",
    keywords: ["hotkey", "keymap", "keyboard", "shortcut", "快捷鍵", "按鍵", "鍵盤"],
    desktopOnly: true,
    frame: "own",
    type: "custom",
    component: ShortcutsSetting,
  },

  // ── Spaces ──
  {
    id: "spaces.manage",
    tab: "spaces",
    label: "",
    keywords: ["members", "people", "share", "AI helper", "key", "token", "invite", "owner", "publish", "backup", "delete space", "remove", "revoke", "成員", "分享", "AI 助手", "金鑰", "邀請", "擁有者", "發布", "備份", "權限", "空間", "刪除", "移除"],
    frame: "own",
    type: "custom",
    component: SpacesAndMembers,
  },

  // ── AI ──
  {
    id: "ai.manage",
    tab: "ai",
    label: "",
    keywords: ["AI", "key", "api", "connection", "token", "model", "assistant", "mcp", "金鑰", "連線", "連線碼", "模型", "助手", "每月上限"],
    ownerOnly: true,
    frame: "own",
    type: "custom",
    component: AiSettings,
  },
  {
    id: "ai.startElsewhere",
    tab: "ai",
    label: "",
    keywords: ["app", "link", "copy", "develop", "code", "repo", "T3 Code", "外部", "連結", "開發", "寫程式", "專案"],
    frame: "own",
    type: "custom",
    component: StartElsewhereSettings,
  },

  // ── Features ──
  {
    id: "modules.library",
    tab: "modules",
    label: "",
    // Generic words only: core names no module (test/moduleBoundary.test.ts).
    keywords: ["module", "feature", "import", "turn off", "模組", "功能", "匯入", "引入", "關掉"],
    // What each feature is, so search finds the list by those words too.
    says: MODULES.flatMap((m) => moduleDeclaration(m.id)?.blurb ?? []),
    frame: "own",
    type: "custom",
    component: ModulesSetting,
  },

  // ── Language ──
  {
    id: "language.app",
    tab: "language",
    label: "Language",
    type: "enum",
    onThisDevice: true,
    default: "system",
    options: [
      { value: "system", label: "System" },
      { value: "en",     label: "English" },
      { value: "zh-TW",  label: "Traditional Chinese" },
    ],
    get: () => getLocalePref(),
    set: (v) => setLocalePref(v as LocalePref),
  },

  // ── Date and time ──
  {
    id: "time.clock",
    tab: "language",
    section: "Date and time",
    label: "",
    keywords: ["time zone", "timezone", "travel", "today", "date", "時區", "旅行", "今天", "日期", "時間", "travelling", "default", "not chosen", "預設", "還沒選過", "ask me when this device's time zone differs", "裝置時區不同時問我"],
    type: "custom",
    component: TimeSetting,
  },
  {
    // The hour a day starts at (what is written before it still counts as the day before).
    id: "daily.day_start",
    tab: "language",
    section: "Date and time",
    label: "",
    keywords: ["day start", "midnight", "late", "stay up", "換日", "一天從幾點開始", "熬夜", "凌晨", "day before", "前一天", "when the day starts"],
    type: "custom",
    component: DayStartSetting,
  },

  // ── Reminders ──
  {
    id: "notifications.push",
    onThisDevice: true,
    // The row's name says it is this device's, so its card needs no heading.
    namesDeviceInList: true,
    tab: "language",
    label: "",
    keywords: ["reminder", "notification", "lock screen", "push", "task", "on time", "screen is locked", "app is closed", "server", "提醒", "通知", "鎖屏", "推播", "任務", "準時", "螢幕鎖住", "沒開", "伺服器", "notifications", "lock-screen reminders", "鎖屏提醒"],
    show: (ctx) => ctx.hasPushReminders === true,
    type: "custom",
    component: PushRemindersSetting,
  },

  // ── Navigation bar › when the app opens ──
  {
    // D5 — where the app lands on launch. The landing is ADDITIVE and
    // non-clobbering: a ?node= deep link always wins (BuilderApp's launch
    // effect checks the URL before applying this).
    id: "home.landing",
    tab: "navigation",
    section: "When the app opens",
    label: "On launch, open",
    onThisDevice: true,
    keywords: ["launch", "start", "open", "landing", "home", "resume", "打開時", "啟動", "開啟", "首頁", "上次"],
    control: { cards: { today: CalendarDays, home: Home, resume: History } },
    type: "enum",
    default: "resume",
    options: [
      { value: "today",  label: "Today's note" },
      { value: "home",   label: "Home page" },
      { value: "resume", label: "Where I left off" },
    ],
    // Plain persistence uses useOption's default storage. No DOM side effect
    // needs replaying at boot (which would also rewrite an unreadable choice).
    get: getLaunchPreference,
    set: (v) => { setPref(PREFS.launchLanding, v); },
  },

  // ── Data and backup ──
  // One name per thing (settings/DataRow.tsx `opens`: what it does is in the step it opens), grouped by what the
  // person wants. Each widget titles itself, so the labels here are empty. `says` lets search find a step by its sentences.
  // Search finds a row by its keywords, which carry its title in both languages.
  {
    // Listed only when two of the person's devices changed a note before they synced (lib/data noteConflicts).
    id: "data.note_conflicts",
    tab: "data",
    label: "",
    keywords: ["two versions", "conflict", "兩個版本", "衝突", "notes with two versions", "有兩個版本的筆記", "backup and export", "備份與匯出"],
    show: (ctx) => ctx.hasNoteConflicts === true,
    type: "custom",
    component: lazyWithReload(() => import("./NoteConflictsSetting").then((m) => ({ default: m.NoteConflictsSetting }))),
  },
  {
    id: "data.full_backup",
    tab: "data",
    section: "Back up and restore",
    label: "",
    keywords: ["full backup", "backup", "restore", "zip", "download", "完整備份", "備份", "還原", "下載", "include version history", "包含版本歷史", "backup and export", "備份與匯出"],
    says: Object.values(FULL_BACKUP),
    type: "custom",
    component: FullBackupDownload,
  },
  {
    id: "data.full_backup_restore",
    tab: "data",
    section: "Back up and restore",
    label: "",
    keywords: ["restore from a backup", "backup", "restore", "zip", "merge", "從備份還原", "備份", "還原", "合併", "backup and export", "備份與匯出"],
    says: Object.values(RESTORE_BACKUP),
    type: "custom",
    component: FullBackupRestore,
  },
  {
    // Only the owner: the file holds every note. The browser version also lists the other half (BringSetting) while it is still empty.
    id: "data.device_file",
    tab: "data",
    section: "Move to another device",
    label: "",
    keywords: ["another device", "new device", "另一台裝置", "新裝置", "take your notes to another device", "帶到另一台裝置", "backup and export", "備份與匯出"],
    ownerOnly: true,
    says: Object.values(DEVICE_FILE),
    type: "custom",
    component: lazyWithReload(() => import("./DeviceFileSetting").then((m) => ({ default: m.DeviceFileSetting })), { floats: false }),
  },
  {
    id: "data.bring_notes",
    tab: "data",
    section: "Move to another device",
    label: "",
    keywords: ["bring notes", "another device", "從另一台裝置帶過來", "bring notes from another device", "backup and export", "備份與匯出"],
    ownerOnly: true,
    says: Object.values(BRING_NOTES),
    show: (ctx) => ctx.canBringNotes === true,
    type: "custom",
    component: lazyWithReload(() => import("./BringSetting").then((m) => ({ default: m.BringSetting }))),
  },
  {
    // The desktop app joins the owner's server. The row is not listed, in the tab or the search, where the server under the page has no join screen (not
    // the desktop app, or the feature switched off: backend routes/peer.ts); SettingsModal asks that once (useJoinScreenHere).
    id: "data.join_devices",
    tab: "data",
    section: "Move to another device",
    label: "",
    keywords: ["join your devices", "devices", "server", "sync", "加入我的裝置", "我的裝置", "伺服器", "同步", "backup and export", "備份與匯出"],
    ...joinRow,
    ownerOnly: true,
    says: Object.values(JOIN),
    type: "custom",
  },
  {
    // The owner's list of devices on the server's page. Not listed where the server has no such list (the feature switched off) or in the desktop app (its
    // own row is the join screen above); SettingsModal asks that once (useDevicesListHere).
    id: "data.my_devices",
    tab: "data",
    section: "Move to another device",
    label: "",
    keywords: ["my devices", "devices", "remove device", "sync", "我的裝置", "裝置", "移除", "同步", "backup and export", "備份與匯出"],
    // the server's list, or on one of the owner's devices the same list asked through it (settings/MyDevicesSetting.tsx)
    ...devicesRow,
    ownerOnly: true,
    type: "custom",
  },
  {
    id: "data.export",
    tab: "data",
    section: "Import and export",
    label: "",
    keywords: ["export as Markdown", "export", "Markdown", "Obsidian", "Logseq", "zip", "匯出", "下載", "匯出成 Markdown", "backup and export", "備份與匯出"],
    says: Object.values(MARKDOWN_EXPORT),
    type: "custom",
    component: MarkdownExportWidget,
  },

  // Import — all data movement (out AND in) lives here.
  // The folder import belongs to the importers module (built in, always on).
  ...BUILT_IN_SETTINGS,
  {
    id: "data.import_tag_packs",
    tab: "data",
    section: "Import and export",
    label: "",
    keywords: ["import a tag pack", "tag pack", "TagPack", "JSON", "tagpack.json", "匯入", "標籤包", "匯入標籤包"],
    says: Object.values(TAG_PACKS),
    type: "custom",
    component: TagPacksWidget,
  },

  // This device — its own copy, deliberately distinct from the full backup
  // above so "the whole workspace" vs "what this device holds" never blur.
  {
    // Which connection may be used is lib/pdfAhead's; the browser version's files are already on this device.
    id: "data.pdf_ahead",
    tab: "data",
    section: DEVICE_COPY_SECTION,
    label: "Get recent PDFs ahead of time",
    onThisDevice: true,
    keywords: ["PDF", "download", "background", "Wi-Fi", "mobile data", "先抓", "下載", "背景", "流量", "網路"],
    show: () => hostKind() === "server" && !!globalThis.caches,
    type: "enum",
    control: { segmented: true },
    storageKey: PREFS.pdfAhead.key,
    default: "auto",
    // Stored as any other; then a download the new choice does not allow ends. A choice that allows more counts from the
    // next start.
    set: (choice: string) => {
      setPref(PREFS.pdfAhead, choice);
      void import("../lib/pdfAhead").then((m) => m.recheckPdfAhead(), () => undefined);
    },
    options: [
      { value: "auto",   label: "Automatic" },
      { value: "always", label: "Always" },
      { value: "never",  label: "Never" },
    ],
  },
  {
    id: "data.location",
    onThisDevice: true,
    tab: "data",
    section: DEVICE_COPY_SECTION,
    label: "",
    keywords: ["where your notes are kept", "storage", "folder", "browser", "local", "儲存", "資料夾", "瀏覽器", "本機", "存在", "筆記存在哪"],
    says: Object.values(STORAGE),
    type: "custom",
    component: StorageLocationWidget,
  },
  {
    id: "data.backup",
    onThisDevice: true,
    tab: "data",
    section: DEVICE_COPY_SECTION,
    label: "",
    keywords: ["device copy", "sqlite", "database", "download", "backup", "這台裝置的副本", "副本", "備份", "資料庫", "download this device's copy", "下載這台裝置的副本"],
    says: [...Object.values(DEVICE_DOWNLOAD), ...Object.values(PAGE_COPY_DOWNLOAD)],
    type: "custom",
    // one of the owner's devices keeps no such copy (lib/hostCapabilities.ts "localNode")
    show: () => hostKind() !== "localNode",
    component: SqliteBackupWidget,
  },
  {
    id: "data.backup_restore",
    onThisDevice: true,
    tab: "data",
    section: DEVICE_COPY_SECTION,
    label: "",
    keywords: ["device copy", "sqlite", "database", "restore", "replace", "reset", "overwrite", "這台裝置的副本", "副本", "還原", "資料庫", "重設", "覆蓋", "restore this device's copy", "還原這台裝置的副本"],
    danger: true,
    says: Object.values(DEVICE_RESTORE),
    type: "custom",
    // Only where a server holds the notes: elsewhere the backend in the page overwrites the restored cache at once, so nothing comes back.
    show: () => hostKind() === "server",
    component: SqliteRestoreWidget,
  },

  // ── About ──
  {
    id: "about.version",
    tab: "about",
    label: "",
    keywords: ["version", "build", "about", "版本", "關於"],
    type: "custom",
    component: AboutVersion,
  },
  {
    id: "whatsnew.list",
    tab: "whatsnew",
    label: "",
    keywords: ["changelog", "release", "update", "new", "更新", "更新紀錄", "新功能"],
    frame: "own",
    type: "custom",
    component: WhatsNewSetting,
  },
  { id: "about.history", tab: "about", label: "Update history", type: "page", page: "whatsnew" },
  // Background jobs that stopped retrying (outbox deliveries): the owner's
  // alone, since the jobs carry notes from every space.
  {
    id: "system.failed_jobs",
    tab: "about",
    // The widget titles itself, and draws nothing while nothing failed.
    label: "",
    keywords: ["failed background jobs", "failed", "error", "retry", "outbox", "backup", "website deploy", "index", "after a day of retries", "running normally", "失敗的背景工作", "失敗", "錯誤", "重試", "背景工作", "系統狀態", "網站部署", "搜尋索引", "正常"],
    ownerOnly: true,
    show: (ctx) => ctx.hasFailedJobs === true,
    type: "custom",
    component: SystemStatusSetting,
  },

  // Last, so the rows that open a long tool follow the settings of their page.
  { id: "appearance.navigation", tab: "appearance", label: "Navigation bar", keywords: ["pin", "導覽列", "釘選"], type: "page", page: "navigation" },
  {
    // A font installed on this computer, offered only where the browser can list them; once chosen it is a choice of 字體.
    id: "note.local_font",
    tab: "notes",
    label: "",
    keywords: ["font", "installed", "local", "computer", "字型", "字體", "電腦", "本機字型", "已安裝", "other fonts on this computer", "電腦裡的其他字型"],
    show: () => canListInstalledFonts(),
    type: "custom",
    component: lazyWithReload(() => import("./LocalFontSetting")),
  },
];

// The row that opens a step stays in this browser when everything on the step does.
for (const row of SETTINGS) {
  if (row.type === "page") row.onThisDevice = SETTINGS.filter((s) => s.tab === row.page).every(isOnThisDevice);
}
