// 電腦版寫檔到磁碟的唯一一處：金鑰、設定、版本檔、標記、AI 回答的連線碼都走這裡。
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 把檔案或資料夾刷到磁碟（斷電後不會留下空的或被截斷的內容）；做不到（例如 Windows 不能開資料夾）就略過。 @param {string} path */
export function fsyncPath(path) {
  try {
    const fd = openSync(path, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch { /* 這個平台刷不了：已知限制，見 docs/desktop/README.md */ }
}

/**
 * 寫暫存檔、刷到磁碟、改名、再刷資料夾：斷電後不是舊的完整內容、就是新的完整內容。檔案只有自己能讀寫（0600）。
 * @param {string} file @param {string} text
 */
export function writeFileDurable(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  // 上次被砍可能留下同名暫存檔；重開既有的檔不會套用 0600，所以一定建新的。
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", 0o600);
  try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
  fsyncPath(dirname(file));
}

/** 備份資料夾名字裡的時間：UTC、到秒（20261226T093000Z）。 @param {Date} date */
export const timeStamp = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
