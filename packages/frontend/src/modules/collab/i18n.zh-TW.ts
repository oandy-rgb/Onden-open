// The wording of live editing (the strip that says who is here, and the notices when it ends), loaded with it: not in the boot
// table (lib/i18n.zh-TW.ts), which every user downloads before the first screen. i18nKeys.test.ts reads this file too.
export const COLLAB_ZH_TW: Record<string, string> = {
  "Editing together: {names}": "正在一起編輯：{names}",
  "Editing together: {names} and {count} more": "正在一起編輯：{names}，還有 {count} 人",
  ", ": "、",
  "Live editing ended. This note is saved the usual way again, and what you typed is kept.": "一起編輯已經結束，這則筆記改回一般儲存；你打的字都還在。",
  "Lost the connection to the shared note. What you typed is kept on this device and is saved when the connection is back.": "和共同編輯的連線中斷了；你打的字留在這台裝置，連上後會存進筆記。",
  "You can no longer edit this note, so live editing ended.": "你已經不能編輯這則筆記，一起編輯結束了。",
  "This note was moved to the trash, so live editing ended.": "這則筆記被移到垃圾桶，一起編輯結束了。",
  "The shared note could not be saved, so live editing ended. What you typed is kept.": "共同編輯暫時存不進這則筆記，已經結束；你打的字都還在。",
};
