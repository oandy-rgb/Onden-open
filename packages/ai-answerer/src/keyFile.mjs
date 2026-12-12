// The connection code is read from a file and from nowhere else: never an argument, never logged, never copied.
import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises";

/** A key file other users can read is refused (POSIX). @param {string} path @returns {Promise<string>} */
export async function readConnectionCode(path) {
  let info;
  try { info = await stat(path); } catch { throw new Error(`讀不到連線碼檔案：${path}`); }
  if (!info.isFile()) throw new Error(`連線碼檔案不是一般檔案：${path}`);
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw new Error(`連線碼檔案的權限太寬（其他使用者讀得到）。請執行：chmod 600 ${path}`);
  }
  const code = (await readFile(path, "utf8")).trim();
  if (!code) throw new Error(`連線碼檔案是空的：${path}`);
  return code;
}

/** Replace the code in the key file (a new code from 設定 › AI). Written beside it and renamed over it, readable by the owner only,
 *  so a running answerer never reads half a code. @param {string} path @param {string} code */
export async function writeConnectionCode(path, code) {
  const trimmed = code.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error("連線碼看起來不完整（不能是空的，也不能含空白）。請把整串複製過來。");
  const temporary = `${path}.new`;
  await writeFile(temporary, `${trimmed}\n`, { mode: 0o600 });
  if (process.platform !== "win32") await chmod(temporary, 0o600);
  await rename(temporary, path);
}
